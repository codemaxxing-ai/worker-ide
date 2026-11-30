/**
 * vinext build engine — the heavy half, isolated from the light runtime.
 *
 * Importing this module pulls in esbuild-wasm and the vendored React/RSC +
 * vinext runtime source (~20 MB). It therefore runs in the dedicated
 * `vite-host` worker (see `auxiliary/vite-host`), invoked over RPC by the
 * preview Durable Object and the deploy workflow, so that build memory never
 * counts against the preview DO's isolate budget.
 */
import { withSpan } from '../../../lib/tracing';
import { ensureEsbuild } from '../esbuild-runtime';
import { MemoryFileSystem } from '../node-fs/memory-file-system';
import { serveDevelopmentModule } from '../runtime/development-module-server';
import { runWithHostDevelopmentMode } from '../runtime/host-development-mode';
import { buildReactRuntimeModules } from '../runtime/react-runtime-modules';
import { seedNodeModules } from '../runtime/seed-node-modules';
import { seedVinextRuntime } from '../runtime/seed-vinext-runtime';
import { SERVER_RUNTIME_EXTERNALS } from '../runtime/server-externals';
import { ViteHost } from '../vite-host';
import { stripIdeManagedConfig } from './vinext';

import type { PluginOption, ViteEnvironmentName } from '../types';
import type { RuntimeBuild } from './types';

/** vinext's App Router worker entry — the server module set's main module. */
const APP_ROUTER_ENTRY = '/__vinext__/dist/server/app-router-entry.js';

/** Load vinext's Vite plugins from the vendored native-plugin bundle. */
function createPlugins(): Promise<PluginOption[]> {
	return import('../../../../auxiliary/vite-host/vendor/native-plugins.mjs').then(({ vinext }) => vinext({ appDir: '/' }));
}

/** Build a Vite host over the project snapshot, with vinext's plugins + runtime. */
function createHost(snapshot: Record<string, string>, options: { hostDevelopment: boolean }): Promise<ViteHost> {
	return ViteHost.create({
		files: stripIdeManagedConfig(snapshot),
		root: '/',
		command: 'build',
		// Preview builds development (full error message + stack from vinext/React);
		// deploy builds production. The app bundle's NODE_ENV must match the shared
		// React modules' (see serverDefine) so the patched react-server-dom-webpack
		// and the renderer agree on __DEV__ internals.
		mode: options.hostDevelopment ? 'development' : 'production',
		createPlugins,
		seedRuntime: (fileSystem) => seedVinextRuntime(fileSystem),
		// Only the preview client (NODE_ENV=development) resolves React's dev
		// builds; deploy stays production and skips seeding them to save memory.
		includeDevelopmentModules: options.hostDevelopment,
	});
}

/**
 * Build the vinext project from a snapshot. `hostDevelopment` selects the
 * preview build (unbundled, HMR-able client references) over the production
 * deploy build (fully bundled, standalone). Returns only the serializable,
 * routable module set — the dev module server rebuilds its own context from the
 * snapshot via {@link serveVinextDevelopmentModule}.
 */
export async function buildVinext(snapshot: Record<string, string>, options: { hostDevelopment: boolean }): Promise<RuntimeBuild> {
	const host = await withSpan('vinext.createHost', () => createHost(snapshot, options));
	const runBuild = (): Promise<unknown> => host.build([...SERVER_RUNTIME_EXTERNALS], APP_ROUTER_ENTRY);
	await withSpan('vinext.hostBuild', () => (options.hostDevelopment ? runWithHostDevelopmentMode(runBuild) : runBuild()));

	return {
		mainModule: 'index.js',
		...(await withSpan('vinext.buildOutput', () => buildVinextOutput(host, options))),
	};
}

/**
 * Assemble the routable build output (`serverModules` + `clientOutput`) from a
 * completed host build, emitting the shared React runtime modules the bundles
 * import (the build externalises `react`/`react-dom`/`scheduler` rather than
 * inlining a copy into each environment). The modules are cached per isolate, so
 * React is compiled once instead of re-bundled on every build pass.
 *
 * The shared modules are referenced by root-absolute paths (`/__react/<env>/…`,
 * see `runtimeImportPath`), so they sit at the output root regardless of which
 * chunk imports them — the rsc worker (`/dist/server`) and the ssr bundle
 * (`/dist/server/ssr/`) both resolve the same `/__react/<env>/…` key. Shared so
 * the host-driven integration tests build the exact production output.
 */
export async function buildVinextOutput(
	host: ViteHost,
	options: { hostDevelopment: boolean },
): Promise<Pick<RuntimeBuild, 'serverModules' | 'clientOutput'>> {
	const { esbuild, fileSystem } = host.devModuleContext();
	// Server React matches the app bundle's mode (see createHost): development in
	// preview, production for deploy. Mixing the two breaks the dev RSC dispatcher.
	const serverDefine = { 'process.env.NODE_ENV': options.hostDevelopment ? '"development"' : '"production"' };
	// The preview client builds as development React (Fast Refresh); deploy stays production.
	const clientDefine = { 'process.env.NODE_ENV': options.hostDevelopment ? '"development"' : '"production"' };
	const reactRuntime = (environment: ViteEnvironmentName, define: Record<string, string>): Promise<Record<string, string>> =>
		withSpan(`react.runtime.${environment}`, () => buildReactRuntimeModules({ esbuild, fileSystem, environment, define }));
	const rscRuntime = await reactRuntime('rsc', serverDefine);
	const ssrRuntime = await reactRuntime('ssr', serverDefine);
	const clientRuntime = await reactRuntime('client', clientDefine);

	return withSpan('vinext.readOutput', () => ({
		serverModules: { ...host.readOutput('/dist/server'), ...rscRuntime, ...ssrRuntime },
		clientOutput: { ...host.readOutput('/dist/client'), ...clientRuntime },
	}));
}

/**
 * Serve a single HMR dev module (`/@vinext-client/…`, `/@vinext-client-dep/…`)
 * from the CURRENT project snapshot — no full rebuild. The snapshot already
 * carries the live (just-edited) source, and the dev module server only needs
 * the vendored `node_modules` + project tree to resolve, transform, and bundle
 * the requested module. Returns the module source, or `undefined` if the path
 * is not a dev module the server produces.
 */
export async function serveVinextDevelopmentModule(pathname: string, snapshot: Record<string, string>): Promise<string | undefined> {
	const esbuild = await withSpan('devmodule.ensureEsbuild', () => ensureEsbuild());
	const fileSystem = MemoryFileSystem.fromSnapshot(stripIdeManagedConfig(snapshot));
	// HMR runs against the development build, so seed the dev React/RSC source.
	await withSpan('devmodule.seed', () => {
		seedNodeModules(fileSystem, { includeDevelopment: true });
		seedVinextRuntime(fileSystem);
	});
	const result = await withSpan('devmodule.serve', () => serveDevelopmentModule(pathname, { esbuild, fileSystem }));
	return result?.code;
}

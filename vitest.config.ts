import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vite-plus';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const vitestRequire = createRequire(import.meta.resolve('vitest'));

const sharedAlias = {
	'@': path.resolve(__dirname, './src'),
	'@shared': path.resolve(__dirname, './shared'),
	'@server': path.resolve(__dirname, './worker'),
	'@worker': path.resolve(__dirname, './worker'),
};

export default defineConfig({
	resolve: {
		alias: [
			...Object.entries(sharedAlias).map(([find, replacement]) => ({ find, replacement })),
			// Storybook also ships Vitest 3 helpers; use the installed runner's versions.
			{
				find: /^@vitest\//,
				replacement: '@vitest/',
				customResolver: (source) => vitestRequire.resolve(source),
			},
		],
	},
	test: {
		// Vitest v4 compatibility: preserve mock call history.
		// Remove after tests no longer rely on calls from setup or earlier tests.
		// https://viteplus.dev/guide/vitest-v5#remove-unneeded-compatibility-settings
		// https://vitest.dev/guide/migration/#clearmocks-is-enabled-by-default
		clearMocks: false,
		// Vitest v4 compatibility: keep separate Vite servers for inline projects.
		// Remove when plugins and config hooks can run once for shared projects.
		// https://viteplus.dev/guide/vitest-v5#remove-unneeded-compatibility-settings
		// https://vitest.dev/guide/migration/#inline-projects-share-the-vite-server-by-default
		sharedViteServer: false,
		projects: [
			// Unit tests - shared utilities, store, pure logic (Node environment)
			{
				// Vitest v4 compatibility: keep this inline project independent of the root config.
				// Remove to inherit root options, including plugins and setup files.
				// https://viteplus.dev/guide/vitest-v5#remove-unneeded-compatibility-settings
				// https://vitest.dev/guide/migration/#inline-projects-inherit-the-root-config-by-default
				extends: false,
				test: {
					// Vitest v4 compatibility: preserve mock call history.
					// Remove after tests no longer rely on calls from setup or earlier tests.
					// https://viteplus.dev/guide/vitest-v5#remove-unneeded-compatibility-settings
					// https://vitest.dev/guide/migration/#clearmocks-is-enabled-by-default
					clearMocks: false,
					name: 'unit',
					include: ['shared/**/*.test.ts', 'src/lib/**/*.test.ts', 'auxiliary/**/*.test.ts', 'test/*.test.ts'],
					environment: 'node',
				},
				resolve: {
					alias: sharedAlias,
				},
			},
			// Worker tests run inside workerd through the Cloudflare Vitest plugin.
			{
				// Vitest v4 compatibility: keep this inline project independent of the root config.
				// Remove to inherit root options, including plugins and setup files.
				// https://viteplus.dev/guide/vitest-v5#remove-unneeded-compatibility-settings
				// https://vitest.dev/guide/migration/#inline-projects-inherit-the-root-config-by-default
				extends: false,
				test: {
					// Vitest v4 compatibility: preserve mock call history.
					// Remove after tests no longer rely on calls from setup or earlier tests.
					// https://viteplus.dev/guide/vitest-v5#remove-unneeded-compatibility-settings
					// https://vitest.dev/guide/migration/#clearmocks-is-enabled-by-default
					clearMocks: false,
					name: 'worker',
					// Avoid cross-file Worker exits with Vitest 5's filesystem module cache.
					fsModuleCache: false,
					maxWorkers: 2,
					include: ['worker/**/*.test.ts'],
					exclude: ['worker/fixtures/**'],
					// Durable Object startup and vinext setup can exceed Vitest’s 5s default.
					testTimeout: 15_000,
				},
				plugins: [
					cloudflareTest({
						remoteBindings: false,
						miniflare: {
							serviceBindings: {
								BIOME: () => new Response('service unavailable', { status: 503 }),
								ESBUILD: () => new Response('service unavailable', { status: 503 }),
								VITE_HOST: () => new Response('service unavailable', { status: 503 }),
								PUSH: () => new Response('service unavailable', { status: 503 }),
								EMAIL: () => new Response('service unavailable', { status: 503 }),
								AI: () => new Response('service unavailable', { status: 503 }),
							},
							// Internal Durable Objects need explicit bindings for tests.
							durableObjects: {
								OrganizationContainerCapacity: { className: 'OrganizationContainerCapacity', useSQLite: true },
								ProjectAgent: { className: 'ProjectAgent', useSQLite: true },
								ProjectCoordinatorV2: { className: 'ProjectCoordinatorV2', useSQLite: true },
								SubAgentWorker: { className: 'SubAgentWorker', useSQLite: true },
								DurableObjectFilesystem: { className: 'DurableObjectFilesystem', useSQLite: true },
							},
						},
						config: true,
					}),
				],
				resolve: {
					alias: [
						...Object.entries(sharedAlias).map(([find, replacement]) => ({ find, replacement })),
						// Storybook also ships Vitest 3 helpers; the Worker must use its runner's versions.
						{
							find: /^@vitest\//,
							replacement: '@vitest/',
							customResolver: (source) => vitestRequire.resolve(source),
						},
					],
				},
			},
			// React component tests - hooks, components
			{
				// Vitest v4 compatibility: keep this inline project independent of the root config.
				// Remove to inherit root options, including plugins and setup files.
				// https://viteplus.dev/guide/vitest-v5#remove-unneeded-compatibility-settings
				// https://vitest.dev/guide/migration/#inline-projects-inherit-the-root-config-by-default
				extends: false,
				define: {
					__APP_VERSION__: JSON.stringify('test-version'),
				},
				test: {
					// Vitest v4 compatibility: preserve mock call history.
					// Remove after tests no longer rely on calls from setup or earlier tests.
					// https://viteplus.dev/guide/vitest-v5#remove-unneeded-compatibility-settings
					// https://vitest.dev/guide/migration/#clearmocks-is-enabled-by-default
					clearMocks: false,
					name: 'react',
					include: ['src/**/*.test.tsx', 'src/features/**/*.test.ts', 'src/hooks/**/*.test.ts'],
					exclude: ['src/lib/**/*.test.ts'],
					environment: 'jsdom',
					// Let jsdom provide Storage instead of Node's file-backed Web Storage globals.
					execArgv: ['--no-experimental-webstorage'],
					setupFiles: ['./src/test-setup.ts'],
				},
				resolve: { alias: sharedAlias },
			},
		],
	},
});

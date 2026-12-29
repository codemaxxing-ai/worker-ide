import globals from 'globals';
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { TLSSocket } from 'node:tls';
import { fileURLToPath } from 'node:url';

import { loadAndParseConfig } from '@cloudflare/config';
import { cloudflare } from '@cloudflare/vite-plugin';
import tailwindcss from '@tailwindcss/vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import react from '@vitejs/plugin-react';
import { defineConfig, transformWithEsbuild } from 'vite-plus';
import { VitePWA } from 'vite-plugin-pwa';

import { DEFAULT_EDITOR_FONT, EDITOR_FONT_FAMILIES } from './shared/constants/editor-fonts';
import { appManifestMetadata } from './src/lib/app-metadata';

import type { Plugin, ResolvedConfig, UserConfig } from 'vite-plus';
import type { ManifestOptions } from 'vite-plugin-pwa';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const commitHash = execSync('git rev-parse HEAD').toString().trim();
function applyDefines(code: string, defines: Record<string, string>): string {
	let result = code;
	for (const [token, value] of Object.entries(defines)) {
		result = result.replaceAll(token, value);
	}
	return result;
}
async function minifyAndHash(code: string, filePath: string): Promise<{ source: string; hash: string }> {
	const result = await transformWithEsbuild(code, filePath, {
		minify: true,
		legalComments: 'none',
	});
	const digest = createHash('sha256').update(result.code).digest('base64');
	return { source: result.code, hash: `sha256-${digest}` };
}

/**
 * Import any `.js` file as a minified source string + SRI hash via `?raw-minified`.
 *
 * Supports an optional `define` map for build-time token replacement (applied
 * before minification so that the replaced values are also minified).
 */
function rawMinifiedPlugin(options?: { define?: Record<string, string> }): Plugin {
	const defines = options?.define ?? {};

	return {
		name: 'raw-minified',
		enforce: 'pre',
		async resolveId(source, importer) {
			if (!source.endsWith('?raw-minified')) return;
			const rawPath = source.slice(0, -'?raw-minified'.length);

			if (rawPath.startsWith('.') || path.isAbsolute(rawPath)) {
				const resolved = importer ? path.resolve(path.dirname(importer), rawPath) : rawPath;
				return resolved + '?raw-minified';
			}

			// Bare module specifier — resolve via import.meta.resolve to avoid Vite's dep optimizer
			const resolved = await import.meta.resolve(rawPath);
			return fileURLToPath(resolved) + '?raw-minified';
		},
		async load(id) {
			if (!id.endsWith('?raw-minified')) return;
			const filePath = id.slice(0, -'?raw-minified'.length);

			const raw = applyDefines(readFileSync(filePath, 'utf8'), defines);
			const { source, hash } = await minifyAndHash(raw, filePath);

			return `export const source = ${JSON.stringify(source)};\nexport const hash = ${JSON.stringify(hash)};\nexport default source;`;
		},
	};
}

/**
 * Emit the FOUC-prevention script as an external, render-blocking `<script>` in `<head>`.
 *
 * - **Dev**: serves the token-replaced script at a virtual URL via middleware.
 * - **Build**: minifies, emits as a content-hashed asset with a deterministic
 *   filename, and injects `<script src="/assets/fouc-prevention-<hash>.js">`
 *   into the HTML.
 *
 * Tokens (`__DEFAULT_EDITOR_FONT__`, `__EDITOR_FONT_FAMILIES__`) are replaced
 * with values from `shared/constants/editor-fonts.ts` so that `index.html`
 * never contains hardcoded font definitions.
 */
function foucPreventionPlugin(): Plugin {
	const scriptPath = path.resolve(__dirname, 'src/lib/fouc-prevention.js');
	const virtualUrl = '/@fouc-prevention.js';

	const defines: Record<string, string> = {
		__DEFAULT_EDITOR_FONT__: JSON.stringify(DEFAULT_EDITOR_FONT),
		__EDITOR_FONT_FAMILIES__: JSON.stringify(EDITOR_FONT_FAMILIES),
	};

	let resolvedConfig: ResolvedConfig;
	let assetFileName: string;

	function processScript(): string {
		return applyDefines(readFileSync(scriptPath, 'utf8'), defines);
	}

	return {
		name: 'fouc-prevention',

		configResolved(config) {
			resolvedConfig = config;
		},

		// Dev: serve the processed script at a virtual URL
		configureServer(server) {
			server.middlewares.use(virtualUrl, (_request, response) => {
				response.setHeader('Content-Type', 'application/javascript');
				response.setHeader('Cache-Control', 'no-cache');
				response.end(processScript());
			});
		},

		// Build: emit the minified script as a content-hashed asset.
		// We compute the hash ourselves and use an explicit `fileName` so
		// the value is deterministic and known before transformIndexHtml runs
		// (no reliance on __VITE_ASSET__ placeholder resolution in HTML).
		async buildStart() {
			if (resolvedConfig.command !== 'build') return;
			const { source } = await minifyAndHash(processScript(), scriptPath);
			// Use the first 8 hex chars of a content hash for a deterministic filename.
			const contentHash = createHash('sha256').update(source).digest('hex').slice(0, 8);
			assetFileName = `assets/fouc-prevention-${contentHash}.js`;
			this.emitFile({
				type: 'asset',
				fileName: assetFileName,
				source,
			});
		},

		// Inject a render-blocking <script src="..."> at the top of <head>
		transformIndexHtml() {
			const source = resolvedConfig.command === 'serve' ? virtualUrl : `/${assetFileName}`;
			return [{ tag: 'script', attrs: { src: source }, injectTo: 'head-prepend' }];
		},
	};
}

/**
 * Prevent Vite from statically detecting `new URL('biome_wasm_bg.wasm', import.meta.url)`
 * in @biomejs/wasm-web and trying to emit the WASM as a bundled asset.
 *
 * Both client and server now pass the WASM module explicitly to the init function,
 * so this default URL inside @biomejs/wasm-web is never used. We replace it with a
 * no-op URL to stop Vite's asset pipeline from processing the original 27+ MiB file.
 *
 * The optimized WASM lives in vendor/biome_wasm_bg.wasm (created by scripts/vendor-wasm.ts).
 */
function biomeWasmNoopPlugin(): Plugin {
	return {
		name: 'biome-wasm-noop',
		enforce: 'pre',
		transform(code, id) {
			if (!id.includes('@biomejs/wasm-web')) return;
			return code.replace(`new URL('biome_wasm_bg.wasm', import.meta.url)`, `new URL('about:blank')`);
		},
	};
}

function justBashWorkerdPlugin(): Plugin {
	return {
		name: 'just-bash-workerd',
		enforce: 'pre',
		transform(code, id) {
			if (!id.includes('node_modules/just-bash/dist/bundle/')) return;
			return code.replaceAll('import.meta.url', JSON.stringify('file:///shell.js'));
		},
	};
}

/** Cloudflare Vite's upgrade adapter reads forwarded protocol instead of the TLS socket. */
function httpsWebSocketPlugin(): Plugin {
	return {
		name: 'https-websocket',
		configureServer(server) {
			server.httpServer?.prependListener('upgrade', (request) => {
				request.headers['x-forwarded-proto'] = request.socket instanceof TLSSocket && request.socket.encrypted ? 'https' : 'http';
				const protocol = request.headers['sec-websocket-protocol'];
				if (request.url?.split('?')[0] !== '/__native-hmr' || typeof protocol !== 'string' || !protocol.startsWith('vite')) return;
				// The Cloudflare adapter otherwise reserves every Vite socket for the editor.
				// It copies headers synchronously before awaiting the Worker response.
				request.headers['sec-websocket-protocol'] = `worker-ide-${protocol}`;
				queueMicrotask(() => {
					// Preserve the browser's offered protocol for the outer upgrade handshake.
					request.headers['sec-websocket-protocol'] = protocol;
				});
			});
		},
	};
}

const appManifest: Partial<ManifestOptions> = { ...appManifestMetadata };

export default defineConfig(async ({ mode, isPreview }): Promise<UserConfig> => {
	const auxiliaryWorkers = await Promise.all(
		['biome', 'esbuild', 'vite-host', 'push', 'email'].map(async (name) => {
			const { config } = await loadAndParseConfig(path.resolve(__dirname, `auxiliary/${name}/cloudflare.config.ts`), {
				mode,
				isPreview: isPreview ?? false,
			});
			if (!config.worker) throw new Error(`Missing auxiliary Worker: ${name}`);
			return { config: config.worker };
		}),
	);
	return {
		run: {
			tasks: {
				'build:app': { command: 'vp build', dependsOn: ['worker:declarations'], cache: false },
				'worker:declarations': { command: 'tsc -p tsconfig.worker.json', dependsOn: ['worker:bindings'] },
				'worker:bindings': { command: 'cf workers types' },
				'typecheck:all': {
					command: 'vp run typecheck:app && vp run typecheck:node && vp run typecheck:worker && vp run typecheck:scripts',
					dependsOn: ['worker:declarations'],
				},
			},
		},
		staged: {
			'*.{ts,tsx}': () => ['vp run typecheck'],
			'*.{js,mjs,cjs,jsx,ts,tsx}': ['vp fmt --check', 'vp run lint:staged'],
			'*.{json,jsonc,css,html,md}': 'vp fmt --check',
			'landing/**/*.{astro,ts,tsx,js,json,css}': () => ['pnpm --dir landing run format', 'pnpm --dir landing run lint'],
		},
		lint: {
			plugins: ['oxc', 'typescript', 'unicorn', 'react', 'import'],
			jsPlugins: [
				'eslint-plugin-react-compiler',
				'eslint-plugin-unused-imports',
				{
					name: 'vite-plus',
					specifier: 'vite-plus/oxlint-plugin',
				},
			],
			categories: {
				correctness: 'warn',
			},
			options: {
				typeAware: true,
				typeCheck: false,
			},
			env: {
				builtin: true,
				es2026: true,
			},
			settings: {
				'better-tailwindcss': { entryPoint: 'src/index.css' },
			},
			ignorePatterns: [
				'dist',
				'dev-dist',
				'.wrangler',
				'.cloudflare',

				'.storybook',
				'storybook-static',
				'worker/lib/preview-scripts',
				'src/features/agent/lib/pcm-processor.js',
				'landing',

				'auxiliary/vite-host/vendor',
				'worker/fixtures/**/worker-env.d.ts',
				'public',
				'playwright-report',
			],
			rules: {
				'typescript/no-meaningless-void-operator': 'off',
				'constructor-super': 'error',
				'for-direction': 'error',
				'getter-return': 'error',
				'no-async-promise-executor': 'error',
				'no-case-declarations': 'error',
				'no-class-assign': 'error',
				'no-compare-neg-zero': 'error',
				'no-cond-assign': 'error',
				'no-const-assign': 'error',
				'no-constant-binary-expression': 'error',
				'no-constant-condition': 'error',
				'no-control-regex': 'error',
				'no-debugger': 'error',
				'no-delete-var': 'error',
				'no-dupe-class-members': 'error',
				'no-dupe-else-if': 'error',
				'no-dupe-keys': 'error',
				'no-duplicate-case': 'error',
				'no-empty': 'error',
				'no-empty-character-class': 'error',
				'no-empty-pattern': 'error',
				'no-empty-static-block': 'error',
				'no-ex-assign': 'error',
				'no-extra-boolean-cast': 'error',
				'no-fallthrough': 'error',
				'no-func-assign': 'error',
				'no-global-assign': 'error',
				'no-import-assign': 'error',
				'no-invalid-regexp': 'error',
				'no-irregular-whitespace': 'error',
				'no-loss-of-precision': 'error',
				'no-misleading-character-class': 'error',
				'no-new-native-nonconstructor': 'error',
				'no-nonoctal-decimal-escape': 'error',
				'no-obj-calls': 'error',
				'no-prototype-builtins': 'error',
				'no-redeclare': 'error',
				'no-regex-spaces': 'error',
				'no-self-assign': 'error',
				'no-setter-return': 'error',
				'no-shadow-restricted-names': 'error',
				'no-sparse-arrays': 'error',
				'no-this-before-super': 'error',
				'no-undef': 'error',
				'no-unexpected-multiline': 'error',
				'no-unreachable': 'error',
				'no-unsafe-finally': 'error',
				'no-unsafe-negation': 'error',
				'no-unsafe-optional-chaining': 'error',
				'no-unused-labels': 'error',
				'no-unused-private-class-members': 'error',
				'no-unused-vars': 'error',
				'no-useless-backreference': 'error',
				'no-useless-catch': 'error',
				'no-useless-escape': 'error',
				'no-with': 'error',
				'require-yield': 'error',
				'use-isnan': 'error',
				'valid-typeof': 'error',
				'no-array-constructor': 'error',
				'no-unused-expressions': 'error',
				'unicorn/catch-error-name': 'error',
				'unicorn/consistent-assert': 'error',
				'unicorn/consistent-date-clone': 'error',
				'unicorn/consistent-empty-array-spread': 'error',
				'unicorn/consistent-existence-index-check': 'error',
				'unicorn/consistent-function-scoping': 'off',
				'unicorn/empty-brace-spaces': 'error',
				'unicorn/error-message': 'error',
				'unicorn/escape-case': 'error',
				'unicorn/explicit-length-check': 'error',
				'unicorn/filename-case': 'error',
				'unicorn/import-style': 'error',
				'unicorn/new-for-builtins': 'error',
				'unicorn/no-abusive-eslint-disable': 'error',
				'unicorn/no-accessor-recursion': 'error',
				'unicorn/no-anonymous-default-export': 'error',
				'unicorn/no-array-callback-reference': 'error',
				'unicorn/no-array-for-each': 'error',
				'unicorn/no-array-method-this-argument': 'error',
				'unicorn/no-array-reduce': 'error',
				'unicorn/no-array-reverse': 'error',
				'unicorn/no-array-sort': 'error',
				'unicorn/no-await-expression-member': 'error',
				'unicorn/no-await-in-promise-methods': 'error',
				'unicorn/no-console-spaces': 'error',
				'unicorn/no-document-cookie': 'error',
				'unicorn/no-empty-file': 'error',
				'unicorn/no-hex-escape': 'error',
				'unicorn/no-immediate-mutation': 'off',
				'unicorn/no-instanceof-builtins': 'error',
				'unicorn/no-invalid-fetch-options': 'error',
				'unicorn/no-invalid-remove-event-listener': 'error',
				'unicorn/no-lonely-if': 'error',
				'unicorn/no-magic-array-flat-depth': 'error',
				'unicorn/no-negated-condition': 'error',
				'unicorn/no-negation-in-equality-check': 'error',
				'unicorn/no-nested-ternary': 'off',
				'unicorn/no-new-array': 'error',
				'unicorn/no-new-buffer': 'error',
				'unicorn/no-null': 'error',
				'unicorn/no-object-as-default-parameter': 'error',
				'unicorn/no-process-exit': 'error',
				'unicorn/no-single-promise-in-promise-methods': 'error',
				'unicorn/no-static-only-class': 'error',
				'unicorn/no-thenable': 'error',
				'unicorn/no-this-assignment': 'error',
				'unicorn/no-typeof-undefined': 'error',
				'unicorn/no-unnecessary-array-flat-depth': 'error',
				'unicorn/no-unnecessary-array-splice-count': 'error',
				'unicorn/no-unnecessary-await': 'error',
				'unicorn/no-unnecessary-slice-end': 'error',
				'unicorn/no-unreadable-array-destructuring': 'error',
				'unicorn/no-unreadable-iife': 'error',
				'unicorn/no-useless-collection-argument': 'error',
				'unicorn/no-useless-error-capture-stack-trace': 'error',
				'unicorn/no-useless-fallback-in-spread': 'error',
				'unicorn/no-useless-length-check': 'error',
				'unicorn/no-useless-promise-resolve-reject': 'error',
				'unicorn/no-useless-spread': 'error',
				'unicorn/no-useless-switch-case': 'error',
				'unicorn/no-useless-undefined': 'error',
				'unicorn/no-zero-fractions': 'error',
				'unicorn/number-literal-case': 'off',
				'unicorn/numeric-separators-style': 'error',
				'unicorn/prefer-add-event-listener': 'error',
				'unicorn/prefer-array-find': 'error',
				'unicorn/prefer-array-flat': 'error',
				'unicorn/prefer-array-flat-map': 'error',
				'unicorn/prefer-array-index-of': 'error',
				'unicorn/prefer-array-some': 'error',
				'unicorn/prefer-at': 'error',
				'unicorn/prefer-bigint-literals': 'error',
				'unicorn/prefer-blob-reading-methods': 'error',
				'unicorn/prefer-class-fields': 'error',
				'unicorn/prefer-classlist-toggle': 'error',
				'unicorn/prefer-code-point': 'error',
				'unicorn/prefer-date-now': 'error',
				'unicorn/prefer-default-parameters': 'error',
				'unicorn/prefer-dom-node-append': 'error',
				'unicorn/prefer-dom-node-dataset': 'error',
				'unicorn/prefer-dom-node-remove': 'error',
				'unicorn/prefer-dom-node-text-content': 'error',
				'unicorn/prefer-event-target': 'error',
				'unicorn/prefer-export-from': 'error',
				'unicorn/prefer-global-this': 'error',
				'unicorn/prefer-includes': 'error',
				'unicorn/prefer-keyboard-event-key': 'error',
				'unicorn/prefer-logical-operator-over-ternary': 'error',
				'unicorn/prefer-math-min-max': 'error',
				'unicorn/prefer-math-trunc': 'error',
				'unicorn/prefer-modern-dom-apis': 'error',
				'unicorn/prefer-modern-math-apis': 'error',
				'unicorn/prefer-module': 'error',
				'unicorn/prefer-native-coercion-functions': 'error',
				'unicorn/prefer-negative-index': 'error',
				'unicorn/prefer-node-protocol': 'error',
				'unicorn/prefer-number-properties': 'error',
				'unicorn/prefer-object-from-entries': 'error',
				'unicorn/prefer-optional-catch-binding': 'error',
				'unicorn/prefer-prototype-methods': 'error',
				'unicorn/prefer-query-selector': 'error',
				'unicorn/prefer-reflect-apply': 'error',
				'unicorn/prefer-regexp-test': 'error',
				'unicorn/prefer-response-static-json': 'error',
				'unicorn/prefer-set-has': 'error',
				'unicorn/prefer-set-size': 'error',
				'unicorn/prefer-single-call': 'error',
				'unicorn/prefer-spread': 'error',
				'unicorn/prefer-string-raw': 'error',
				'unicorn/prefer-string-replace-all': 'error',
				'unicorn/prefer-string-slice': 'error',
				'unicorn/prefer-string-starts-ends-with': 'error',
				'unicorn/prefer-string-trim-start-end': 'error',
				'unicorn/prefer-structured-clone': 'error',
				'unicorn/prefer-ternary': 'error',
				'unicorn/prefer-top-level-await': 'error',
				'unicorn/prefer-type-error': 'off',
				'unicorn/relative-url-style': 'error',
				'unicorn/require-array-join-separator': 'error',
				'unicorn/require-module-attributes': 'error',
				'unicorn/require-module-specifiers': 'error',
				'unicorn/require-number-to-fixed-digits-argument': 'error',
				'unicorn/switch-case-braces': 'error',
				'unicorn/text-encoding-identifier-case': 'error',
				'unicorn/throw-new-error': 'error',
				'react-compiler/react-compiler': 'error',
				'unused-imports/no-unused-imports': 'error',
				'unused-imports/no-unused-vars': [
					'warn',
					{
						vars: 'all',
						varsIgnorePattern: '^_',
						args: 'after-used',
						argsIgnorePattern: '^_',
					},
				],
				'import/named': 'error',
				'import/namespace': 'error',
				'import/default': 'error',
				'import/export': 'error',
				'import/no-named-as-default': 'warn',
				'import/no-named-as-default-member': 'warn',
				'import/no-duplicates': 'warn',
				'react/rules-of-hooks': 'error',
				'react/static-components': 'error',
				'react/use-memo': 'error',
				'react/preserve-manual-memoization': 'error',
				'react/immutability': 'error',
				'react/globals': 'error',
				'react/refs': 'error',
				'react/set-state-in-effect': 'error',
				'react/error-boundaries': 'error',
				'react/purity': 'error',
				'react/set-state-in-render': 'error',
				'react/unsupported-syntax': 'warn',
				'react/only-export-components': [
					'error',
					{
						allowConstantExport: true,
					},
				],
				'typescript/ban-ts-comment': 'error',
				'typescript/no-duplicate-enum-values': 'error',
				'typescript/no-empty-object-type': 'error',
				'typescript/no-explicit-any': 'error',
				'typescript/no-extra-non-null-assertion': 'error',
				'typescript/no-misused-new': 'error',
				'typescript/no-namespace': 'error',
				'typescript/no-non-null-asserted-optional-chain': 'error',
				'typescript/no-require-imports': 'error',
				'typescript/no-this-alias': 'error',
				'typescript/no-unnecessary-type-constraint': 'error',
				'typescript/no-unsafe-declaration-merging': 'error',
				'typescript/no-unsafe-function-type': 'error',
				'typescript/no-wrapper-object-types': 'error',
				'typescript/prefer-as-const': 'error',
				'typescript/prefer-namespace-keyword': 'error',
				'typescript/triple-slash-reference': 'error',
				'vite-plus/prefer-vite-plus-imports': 'error',
			},
			overrides: [
				{ files: ['worker/templates.ts'], rules: { 'import/default': 'off' } },
				{ files: ['test/agent-runtime/fixture.ts'], rules: { 'import/export': 'off' } },
				{ files: ['src/**/*.test.{ts,tsx}', 'src/**/*.stories.{ts,tsx}'], rules: { 'no-restricted-imports': 'off' } },
				{ files: ['worker/fixtures/**'], rules: { 'vite-plus/prefer-vite-plus-imports': 'off' } },
				{
					files: ['**/*.ts', '**/*.tsx', '**/*.mts', '**/*.cts'],
					rules: {
						'constructor-super': 'off',
						'getter-return': 'off',
						'no-class-assign': 'off',
						'no-const-assign': 'off',
						'no-dupe-class-members': 'off',
						'no-dupe-keys': 'off',
						'no-func-assign': 'off',
						'no-import-assign': 'off',
						'no-new-native-nonconstructor': 'off',
						'no-obj-calls': 'off',
						'no-redeclare': 'off',
						'no-setter-return': 'off',
						'no-this-before-super': 'off',
						'no-undef': 'off',
						'no-unreachable': 'off',
						'no-unsafe-negation': 'off',
						'no-var': 'error',
						'no-with': 'off',
						'prefer-const': 'error',
						'prefer-rest-params': 'error',
						'prefer-spread': 'error',
					},
				},
				{
					files: ['**/*.{ts,tsx}'],
					rules: {
						'no-unused-expressions': [
							'error',
							{
								allowTaggedTemplates: true,
							},
						],
						'typescript/no-floating-promises': 'error',
						'typescript/consistent-type-assertions': [
							'error',
							{
								assertionStyle: 'never',
							},
						],
					},
					globals: Object.fromEntries(Object.keys(globals.browser).map((name) => [name, 'readonly'])),
					env: {
						es2022: true,
					},
				},
				{
					files: ['worker/fixtures/**/*.{ts,tsx}'],
					rules: {
						'react/only-export-components': 'off',
					},
				},
				{
					files: ['src/**/*.{ts,tsx}'],
					rules: {
						'no-restricted-imports': [
							'error',
							{
								patterns: [
									{
										group: ['@worker/**', '@server/**'],
										allowTypeImports: true,
										message: 'Browser code may import Worker route types, but not Worker runtime values.',
									},
								],
							},
						],
					},
				},
				{
					files: ['worker/**/*.{ts,tsx}', 'shared/**/*.{ts,tsx}'],
					rules: {
						'no-restricted-imports': [
							'error',
							{
								patterns: [
									{
										group: ['@/**'],
										message: 'Worker and shared code must not depend on browser modules.',
									},
								],
							},
						],
					},
				},
				{
					files: ['**/*.stories.@(ts|tsx|js|jsx|mjs|cjs)', '**/*.story.@(ts|tsx|js|jsx|mjs|cjs)'],
					rules: {
						'storybook/await-interactions': 'error',
						'storybook/context-in-play-function': 'error',
						'storybook/default-exports': 'error',
						'storybook/hierarchy-separator': 'warn',
						'storybook/no-redundant-story-name': 'warn',
						'storybook/no-renderer-packages': 'error',
						'storybook/prefer-pascal-case': 'warn',
						'storybook/story-exports': 'error',
						'storybook/use-storybook-expect': 'error',
						'storybook/use-storybook-testing-library': 'error',
						'import/no-anonymous-default-export': 'off',
						'react/rules-of-hooks': 'off',
					},
					jsPlugins: ['eslint-plugin-storybook'],
				},
				{
					files: ['.storybook/main.@(js|cjs|mjs|ts)'],
					rules: {
						'storybook/no-uninstalled-addons': 'error',
					},
					jsPlugins: ['eslint-plugin-storybook'],
				},
				{
					files: ['**/*.stories.{ts,tsx}'],
					rules: {
						'storybook/no-renderer-packages': 'off',
					},
					jsPlugins: ['eslint-plugin-storybook'],
				},
				{
					files: ['src/**/*.{ts,tsx}'],
					rules: {
						'better-tailwindcss/enforce-consistent-class-order': 'error',
						'better-tailwindcss/enforce-consistent-line-wrapping': [
							'error',
							{
								indent: 'tab',
								strictness: 'loose',
							},
						],
						'better-tailwindcss/no-deprecated-classes': 'error',
						'better-tailwindcss/no-duplicate-classes': 'error',
						'better-tailwindcss/no-unnecessary-whitespace': 'error',
						'better-tailwindcss/enforce-canonical-classes': 'error',
						'better-tailwindcss/no-concatenated-classes': 'error',
						'better-tailwindcss/no-conflicting-classes': 'error',
						'better-tailwindcss/no-unknown-classes': 'error',
					},
					jsPlugins: ['eslint-plugin-better-tailwindcss'],
				},
				{
					files: ['**/*.test.{ts,tsx}', '**/test-helpers.ts'],
					rules: {
						'no-restricted-imports': 'off',
						'better-tailwindcss/no-unknown-classes': 'off',
						'typescript/consistent-type-assertions': 'off',
					},
					jsPlugins: ['eslint-plugin-better-tailwindcss'],
				},
				{
					files: ['src/lib/fouc-prevention.js'],
					rules: {
						'no-empty': [
							'error',
							{
								allowEmptyCatch: true,
							},
						],
					},
					globals: {
						...Object.fromEntries(Object.keys(globals.browser).map((name) => [name, 'readonly'])),
						__DEFAULT_EDITOR_FONT__: 'readonly',
						__EDITOR_FONT_FAMILIES__: 'readonly',
					},
				},
			],
		},
		test: {
			// Vitest v4 compatibility: preserve mock call history.
			// Remove after tests no longer rely on calls from setup or earlier tests.
			// https://viteplus.dev/guide/vitest-v5#remove-unneeded-compatibility-settings
			// https://vitest.dev/guide/migration/#clearmocks-is-enabled-by-default
			clearMocks: false,
		},
		fmt: {
			printWidth: 140,
			singleQuote: true,
			semi: true,
			useTabs: true,
			trailingComma: 'all',
			sortPackageJson: false,
			overrides: [
				{
					files: ['*.md'],
					options: {
						useTabs: false,
					},
				},
			],
			ignorePatterns: ['storybook-static', 'AGENTS.md', 'landing', 'public', 'playwright-report', 'auxiliary/vite-host/vendor'],
		},
		plugins: [
			httpsWebSocketPlugin(),
			basicSsl({
				domains: ['localhost', 'content.localhost', '*.content.localhost', 'git.localhost'],
				certDir: '.local-certificates',
			}),
			rawMinifiedPlugin(),
			foucPreventionPlugin(),
			biomeWasmNoopPlugin(),
			justBashWorkerdPlugin(),
			tailwindcss(),
			react(),
			cloudflare({
				auxiliaryWorkers,
			}),
			VitePWA({
				registerType: 'prompt',
				manifest: appManifest,
				workbox: {
					navigateFallback: '/index.html',
					navigateFallbackDenylist: [/^\/api\//, /^\/p\//, /^\/docs/],
					globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
					runtimeCaching: [
						{
							urlPattern: ({ sameOrigin, url }) =>
								sameOrigin &&
								!url.pathname.startsWith('/api/') &&
								!url.pathname.startsWith('/p/') &&
								!url.pathname.startsWith('/docs') &&
								!/\.[^/]+$/.test(url.pathname),
							handler: 'NetworkFirst',
							options: {
								cacheName: 'app-shell',
								networkTimeoutSeconds: 3,
								cacheableResponse: {
									statuses: [200],
								},
							},
						},
					],
					importScripts: ['/push-sw.js'],
				},
				devOptions: {
					enabled: true,
				},
			}),
		],
		define: {
			__APP_VERSION__: JSON.stringify(commitHash),
		},
		resolve: {
			alias: {
				'@': path.resolve(__dirname, './src'),
				'@shared': path.resolve(__dirname, './shared'),
				'@server': path.resolve(__dirname, './worker'),
				'@worker': path.resolve(__dirname, './worker'),
				'esbuild-wasm': 'esbuild-wasm/lib/browser.js',
				// Force just-bash's code-split ESM entry instead of its `browser` export
				// (which the Workers build would otherwise pick). The browser build inlines
				// every optional command and runs turndown's `require()` at module load,
				// which is fatal in the Workers runtime; the main build keeps them lazy.
				'just-bash': path.resolve(__dirname, 'node_modules/just-bash/dist/bundle/index.js'),
			},
		},
		optimizeDeps: {
			exclude: ['@biomejs/wasm-web'],
		},
		build: {
			sourcemap: true,
			rolldownOptions: {
				output: {
					codeSplitting: {
						groups: [
							{ name: 'codemirror', test: /node_modules\/(?:@codemirror|@lezer)\// },
							{ name: 'react', test: /node_modules\/(?:react|react-dom|scheduler)\// },
							{ name: 'ui', test: /node_modules\/(?:@base-ui|class-variance-authority|clsx|tailwind-merge|lucide-react)\// },
							{ name: 'data', test: /node_modules\/(?:@tanstack|zustand|hono)\// },
						],
					},
				},
			},
		},
		server: {
			// Freeze the host source during E2E runs; project preview HMR uses its own runtime.
			// oxlint-disable-next-line unicorn/no-null -- Vite disables file watching with null.
			watch: process.env.WORKER_IDE_E2E === '1' ? null : undefined,
			cors: false,
			port: 3000,
			host: '0.0.0.0',
			// Preview hosts use signed flat labels under content.localhost.
			allowedHosts: ['.localhost'],
		},
	};
});

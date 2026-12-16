import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { storybookTest } from '@storybook/addon-vitest/vitest-plugin';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { playwright } from 'vite-plus/test/browser-playwright';
import { defineConfig } from 'vite-plus';

const dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.join(dirname, '../');

export default defineConfig({
	plugins: [
		tailwindcss(),
		react(),
		storybookTest({
			configDir: path.join(projectRoot, '.storybook'),
			storybookScript: 'bun run storybook --ci',
		}),
	],
	resolve: {
		alias: {
			'@': path.join(projectRoot, 'src'),
			'@shared': path.join(projectRoot, 'shared'),
			'virtual:pwa-register/react': path.join(projectRoot, '.storybook/mock-pwa.ts'),
		},
	},
	define: {
		__APP_VERSION__: '"storybook"',
	},
	optimizeDeps: {
		include: ['react-dom/client', 'better-auth/react', 'better-auth/client/plugins'],
	},
	test: {
		// Vitest v4 compatibility: preserve mock call history.
		// Remove after tests no longer rely on calls from setup or earlier tests.
		// https://viteplus.dev/guide/vitest-v5#remove-unneeded-compatibility-settings
		// https://vitest.dev/guide/migration/#clearmocks-is-enabled-by-default
		clearMocks: false,
		name: 'storybook',
		fileParallelism: false,
		maxWorkers: 1,
		browser: {
			locators: {
				// Vitest v4 compatibility: keep partial, case-insensitive locator matching.
				// Remove after updating locators for full, case-sensitive matches.
				// https://viteplus.dev/guide/vitest-v5#remove-unneeded-compatibility-settings
				// https://vitest.dev/guide/migration/#locators-are-strict-by-default
				exact: false,
			},
			enabled: true,
			headless: true,
			provider: playwright(),
			instances: [{ browser: 'chromium' }],
		},
		setupFiles: [path.join(projectRoot, '.storybook/vitest.setup.ts')],
	},
});

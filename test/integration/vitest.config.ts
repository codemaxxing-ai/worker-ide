import path from 'node:path';

import { loadEnv, defineConfig } from 'vite-plus';

/**
 * Vitest configuration for integration tests.
 *
 * These tests run against a live server instance (local or remote).
 *
 * Environment Variables:
 * - TEST_BASE_URL: Target server URL (default: https://localhost:3000)
 */
export default defineConfig(({ mode }) => {
	const environment = loadEnv(mode, process.cwd(), '');
	return {
		test: {
			// Vitest v4 compatibility: preserve mock call history.
			// Remove after tests no longer rely on calls from setup or earlier tests.
			// https://viteplus.dev/guide/vitest-v5#remove-unneeded-compatibility-settings
			// https://vitest.dev/guide/migration/#clearmocks-is-enabled-by-default
			clearMocks: false,
			include: ['test/integration/**/*.test.ts'],
			globals: true,
			testTimeout: 120_000,
			hookTimeout: 120_000,
			pool: 'threads',
			maxWorkers: 1,
			fileParallelism: false,
			reporters: ['default'],
			env: {
				TEST_BASE_URL: environment.TEST_BASE_URL || 'https://localhost:3000',
			},
		},
		resolve: {
			alias: {
				'@': path.resolve(import.meta.dirname!, '../../src'),
				'@shared': path.resolve(import.meta.dirname!, '../../shared'),
			},
		},
	};
});

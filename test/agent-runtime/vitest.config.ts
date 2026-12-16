import { defineConfig } from 'vite-plus';

export default defineConfig({
	test: {
		// Vitest v4 compatibility: preserve mock call history.
		// Remove after tests no longer rely on calls from setup or earlier tests.
		// https://viteplus.dev/guide/vitest-v5#remove-unneeded-compatibility-settings
		// https://vitest.dev/guide/migration/#clearmocks-is-enabled-by-default
		clearMocks: false,
		include: ['test/agent-runtime/**/*.test.ts'],
		environment: 'node',
		fileParallelism: false,
		testTimeout: 15_000,
		hookTimeout: 30_000,
	},
});

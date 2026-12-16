import { defineConfig } from 'cf/config';

import * as entrypoint from './index.ts' with { type: 'cf-worker' };

export default defineConfig({
	worker: {
		name: 'esbuild-worker',
		compatibilityDate: '2026-10-19',
		compatibilityFlags: ['nodejs_compat'],
		entrypoint,
		workersDev: false,
		previewUrls: false,
		observability: {
			issues: {
				enabled: true,
			},
			logs: {
				enabled: true,
				headSamplingRate: 1,
			},
			traces: {
				enabled: true,
				headSamplingRate: 0.05,
			},
		},
	},
});

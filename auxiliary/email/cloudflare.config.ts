import { bindings, defineConfig, triggers } from 'cf/config';

import * as entrypoint from './index.ts' with { type: 'cf-worker' };

export default defineConfig({
	accountId: 'd64471fef208e0cf9687449dc8a5878b',
	worker: {
		name: 'email-worker',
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
		triggers: [
			triggers.queue({
				maxBatchSize: 2,
				maxBatchTimeout: 10,
				maxRetries: 3,
				name: 'worker-ide-email',
			}),
			triggers.queue({
				maxBatchSize: 1,
				maxBatchTimeout: 1,
				maxRetries: 3,
				name: 'worker-ide-email-high',
			}),
		],
		env: {
			EMAIL_FROM: bindings.text('Codemaxxing.ai <noreply@codemaxxing.ai>'),
			EMAIL: bindings.sendEmail({
				dev: {
					remote: true,
				},
			}),
			EMAIL_QUEUE: bindings.queue({
				name: 'worker-ide-email',
			}),
			EMAIL_HIGH_QUEUE: bindings.queue({
				name: 'worker-ide-email-high',
			}),
		},
	},
});

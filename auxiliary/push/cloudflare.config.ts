import { bindings, defineConfig, triggers } from 'cf/config';

import * as entrypoint from './index.ts' with { type: 'cf-worker' };

export default defineConfig({
	worker: {
		name: 'push-worker',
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
				maxBatchSize: 30,
				maxBatchTimeout: 5,
				maxRetries: 3,
				name: 'worker-ide-push',
			}),
			triggers.queue({
				maxBatchSize: 10,
				maxBatchTimeout: 1,
				maxRetries: 3,
				name: 'worker-ide-push-high',
			}),
		],
		env: {
			VAPID_SUBJECT: bindings.text('mailto:support@codemaxxing.ai'),
			VAPID_PUBLIC_KEY: bindings.secret(),
			VAPID_PRIVATE_KEY: bindings.secret(),
			KV_PUSH_SUBSCRIPTION: bindings.kv({
				id: '190f895e11114532a070bdc243874ef5',
			}),
			PUSH_QUEUE: bindings.queue({
				name: 'worker-ide-push',
			}),
			PUSH_HIGH_QUEUE: bindings.queue({
				name: 'worker-ide-push-high',
			}),
		},
	},
});

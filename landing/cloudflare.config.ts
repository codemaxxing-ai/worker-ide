import { bindings, defineConfig } from 'cf/config';

export default defineConfig({
	worker: {
		name: 'codemaxxing-landing',
		compatibilityDate: '2026-10-19',
		compatibilityFlags: ['nodejs_compat'],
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
		assets: {
			notFoundHandling: '404-page',
		},
		env: {
			ASSETS: bindings.assets(),
		},
	},
});

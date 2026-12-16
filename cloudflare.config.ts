import { bindings, defineConfig, defineContainer, defineWorker, exports, triggers } from 'cf/config';

import * as entrypoint from './worker/index.ts' with { type: 'cf-worker' };
import biomeConfiguration from './auxiliary/biome/cloudflare.config.ts';
import esbuildConfiguration from './auxiliary/esbuild/cloudflare.config.ts';
import viteHostConfiguration from './auxiliary/vite-host/cloudflare.config.ts';
import pushConfiguration from './auxiliary/push/cloudflare.config.ts';
import emailConfiguration from './auxiliary/email/cloudflare.config.ts';

const filesystemWorker = defineWorker({
	name: 'worker-ide',
	compatibilityDate: '2026-10-19',
	entrypoint,
	exports: { DurableObjectFilesystem: exports.durableObject({ storage: 'sqlite' }) },
});

const computer = defineContainer({
	// Preserve the existing application's case-sensitive name.
	name: 'worker-ide-durableobjectfilesystem',
	schedulingPolicy: 'durable-object',
	images: { computer: { dockerfile: './Dockerfile.computer' } },
});

export default defineConfig(({ mode }) => {
	const appOrigin = mode === 'development' ? (process.env.TEST_BASE_URL ?? 'https://localhost:3000') : 'https://codemaxxing.app';
	const contentOrigin = new URL(appOrigin);
	contentOrigin.hostname = mode === 'development' ? 'content.localhost' : 'codemaxxing.net';
	return {
		accountId: 'd64471fef208e0cf9687449dc8a5878b',
		worker: {
			name: 'worker-ide',
			compatibilityDate: '2026-10-19',
			compatibilityFlags: ['nodejs_compat'],
			entrypoint,
			workersDev: false,
			previewUrls: false,
			limits: {
				subrequests: 100_000,
			},
			cache: {
				enabled: true,
			},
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
					headSamplingRate: 1,
				},
			},
			assets: {
				notFoundHandling: 'single-page-application',
				runWorkerFirst: true,
			},
			domains: ['codemaxxing.app', 'git.codemaxxing.app'],
			triggers: [
				triggers.fetch({
					pattern: '*.codemaxxing.net/*',
					zone: 'codemaxxing.net',
				}),
				triggers.fetch({
					pattern: 'codemaxxing.net/*',
					zone: 'codemaxxing.net',
				}),
				triggers.scheduled({
					schedule: '0 3 * * *',
				}),
				...(mode === 'test'
					? []
					: [
							triggers.queue({
								maxBatchSize: 10,
								maxBatchTimeout: 5,
								name: 'artifacts-push-events',
							}),
						]),
			],
			env: {
				APP_ORIGIN: bindings.text(appOrigin),
				CONTENT_ORIGIN: bindings.text(contentOrigin.origin),
				PREVIEW_SECRET: bindings.secret(),
				BETTER_AUTH_SECRET: bindings.secret(),
				GITHUB_CLIENT_ID: bindings.secret(),
				GITHUB_CLIENT_SECRET: bindings.secret(),
				GOOGLE_CLIENT_ID: bindings.secret(),
				GOOGLE_CLIENT_SECRET: bindings.secret(),
				CLOUDFLARE_OAUTH_CLIENT_ID: bindings.secret(),
				CLOUDFLARE_OAUTH_CLIENT_SECRET: bindings.secret(),
				ANALYTICS_API: bindings.analyticsEngineDataset({
					name: 'worker_ide_api',
				}),
				ANALYTICS_PROJECTS: bindings.analyticsEngineDataset({
					name: 'worker_ide_projects',
				}),
				ANALYTICS_AI: bindings.analyticsEngineDataset({
					name: 'worker_ide_ai',
				}),
				ANALYTICS_PREVIEW: bindings.analyticsEngineDataset({
					name: 'worker_ide_preview',
				}),
				ANALYTICS_AUTH: bindings.analyticsEngineDataset({
					name: 'worker_ide_auth',
				}),
				ANALYTICS_WS: bindings.analyticsEngineDataset({
					name: 'worker_ide_ws',
				}),
				ANALYTICS_STT: bindings.analyticsEngineDataset({
					name: 'worker_ide_stt',
				}),
				ARTIFACTS: bindings.artifacts({
					namespace: 'ide',
					dev: {
						remote: true,
					},
				}),
				DB: bindings.d1({
					name: 'worker-ide-auth',
					id: 'd31c3f46-924a-43c9-ba11-2322e0acd35b',
				}),
				STORAGE_BUCKET: bindings.r2({
					name: 'worker-ide-storage',
				}),
				BIOME: bindings.worker({
					worker: biomeConfiguration.worker,
				}),
				ESBUILD: bindings.worker({
					worker: esbuildConfiguration.worker,
				}),
				VITE_HOST: bindings.worker({
					worker: viteHostConfiguration.worker,
				}),
				PUSH: bindings.worker({
					worker: pushConfiguration.worker,
				}),
				EMAIL: bindings.worker({
					worker: emailConfiguration.worker,
				}),
				DurableObjectFilesystem: bindings.durableObject({
					worker: filesystemWorker,
					exportName: 'DurableObjectFilesystem',
				}),
				DEPLOY_WORKFLOW: bindings.workflow({
					name: 'worker-ide-deploy',
					worker: 'worker-ide',
					exportName: 'DeployWorkflow',
				}),
				AI: bindings.ai({
					dev: {
						remote: true,
					},
				}),
				BROWSER: bindings.browser({
					dev: {
						remote: true,
					},
				}),
				IMAGES: bindings.images({}),
				CF_VERSION_METADATA: bindings.versionMetadata(),
				AI_RATE_LIMITER: bindings.rateLimit({
					namespace: '1001',
					simple: {
						limit: 300,
						period: 60,
					},
				}),
				PREVIEW_RATE_LIMITER: bindings.rateLimit({
					namespace: '1002',
					simple: {
						limit: 1000,
						period: 60,
					},
				}),
				API_RATE_LIMITER: bindings.rateLimit({
					namespace: '1003',
					simple: {
						limit: 500,
						period: 60,
					},
				}),
				STORAGE_RATE_LIMITER: bindings.rateLimit({
					namespace: '1004',
					simple: {
						limit: 100,
						period: 60,
					},
				}),
				LOADER: bindings.workerLoader(),
				ASSETS: bindings.assets(),
			},
			exports: {
				DurableObjectFilesystem: exports.durableObject({ storage: 'sqlite', container: mode === 'test' ? undefined : computer }),
				ProjectCoordinatorV2: exports.durableObject({ storage: 'sqlite' }),
				ProjectMetadata: exports.durableObject({ storage: 'sqlite' }),
				OrganizationContainerCapacity: exports.durableObject({ storage: 'sqlite' }),
				ProjectAgent: exports.durableObject({ storage: 'sqlite' }),

				default: exports.worker({
					cache: {
						enabled: false,
					},
				}),
				BuildArtifact: exports.worker({
					cache: {
						enabled: true,
					},
				}),
				DeployWorkflow: exports.workflow({
					name: 'worker-ide-deploy',
				}),
			},
		},
		containers: mode === 'test' ? [] : [computer],
	};
});

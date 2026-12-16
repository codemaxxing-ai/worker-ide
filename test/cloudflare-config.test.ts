import path from 'node:path';

import { loadAndParseConfig } from '@cloudflare/config';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

async function loadConfiguration(mode: string) {
	const { config } = await loadAndParseConfig(path.resolve('cloudflare.config.ts'), { mode, isPreview: false });
	if (!config.worker) throw new Error('Missing application Worker');
	return { ...config, worker: config.worker };
}

describe('Cloudflare configuration', () => {
	afterEach(() => vi.unstubAllEnvs());
	it('preserves the deployed namespaces, resources, routes, and Computer image', async () => {
		const configuration = await loadConfiguration('production');
		expect(configuration.worker.name).toBe('worker-ide');
		expect(configuration.worker.compatibilityDate).toBe('2026-10-19');
		expect(configuration.worker.exports).toMatchObject({
			DurableObjectFilesystem: { type: 'durable-object', storage: 'sqlite' },
			ProjectCoordinatorV2: { type: 'durable-object', storage: 'sqlite' },
			ProjectMetadata: { type: 'durable-object', storage: 'sqlite' },
			OrganizationContainerCapacity: { type: 'durable-object', storage: 'sqlite' },
			ProjectAgent: { type: 'durable-object', storage: 'sqlite' },
			DeployWorkflow: { type: 'workflow', name: 'worker-ide-deploy' },
			BuildArtifact: { type: 'worker', cache: { enabled: true } },
		});
		expect(configuration.worker.env).toMatchObject({
			DB: { type: 'd1', id: 'd31c3f46-924a-43c9-ba11-2322e0acd35b' },
			DurableObjectFilesystem: { type: 'durable-object', worker: 'worker-ide', exportName: 'DurableObjectFilesystem' },
			PUSH: { type: 'worker', worker: 'push-worker' },
			EMAIL: { type: 'worker', worker: 'email-worker' },
			ARTIFACTS: { type: 'artifacts', namespace: 'ide', dev: { remote: true } },
		});
		expect(configuration.worker.domains).toEqual(['codemaxxing.app', 'git.codemaxxing.app']);
		expect(configuration.worker.triggers).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ type: 'fetch', pattern: '*.codemaxxing.net/*' }),
				expect.objectContaining({ type: 'scheduled', schedule: '0 3 * * *' }),
				expect.objectContaining({ type: 'queue', name: 'artifacts-push-events', maxBatchSize: 10 }),
			]),
		);
		expect(configuration.containers).toEqual([
			expect.objectContaining({
				name: 'worker-ide-durableobjectfilesystem',
				schedulingPolicy: 'durable-object',
				images: { computer: { dockerfile: './Dockerfile.computer' } },
			}),
		]);
	});

	it('uses local origins in development', async () => {
		const { worker } = await loadConfiguration('development');
		expect(worker.env).toMatchObject({
			APP_ORIGIN: { type: 'text', value: 'https://localhost:3000' },
			CONTENT_ORIGIN: { type: 'text', value: 'https://content.localhost:3000' },
		});
	});

	it('matches the alternate test server port in development', async () => {
		vi.stubEnv('TEST_BASE_URL', 'https://localhost:3100');
		const { worker } = await loadConfiguration('development');
		expect(worker.env).toMatchObject({
			APP_ORIGIN: { type: 'text', value: 'https://localhost:3100' },
			CONTENT_ORIGIN: { type: 'text', value: 'https://content.localhost:3100' },
		});
	});

	it('keeps Worker tests independent of Docker and queue consumers', async () => {
		const configuration = await loadConfiguration('test');
		expect(configuration.containers).toEqual([]);
		expect(configuration.worker.exports?.DurableObjectFilesystem).toEqual({ type: 'durable-object', storage: 'sqlite' });
		expect(configuration.worker.triggers?.some((trigger) => trigger.type === 'queue')).toBe(false);
		expect(configuration.worker.env?.DB).toMatchObject({ type: 'd1', id: 'd31c3f46-924a-43c9-ba11-2322e0acd35b' });
	});
});

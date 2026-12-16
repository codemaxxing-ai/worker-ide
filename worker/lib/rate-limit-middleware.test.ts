import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vite-plus/test';

describe('API_RATE_LIMITER binding', () => {
	it('is available in the test environment', () => {
		expect(env.API_RATE_LIMITER).toBeDefined();
	});

	it('allows requests under the limit', async () => {
		const result = await env.API_RATE_LIMITER.limit({ key: 'test-user-allow' });
		expect(result.success).toBe(true);
	});
});

describe('STORAGE_RATE_LIMITER binding', () => {
	it('is available in the test environment', () => {
		expect(env.STORAGE_RATE_LIMITER).toBeDefined();
	});

	it('allows requests under the limit', async () => {
		const result = await env.STORAGE_RATE_LIMITER.limit({ key: 'test-project-allow' });
		expect(result.success).toBe(true);
	});
});

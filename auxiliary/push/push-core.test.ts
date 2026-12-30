import { WebPushResult, createWebPushClient, generateVapidKeys } from '@joyful.tools/web-push';
import { describe, expect, it, vi } from 'vite-plus/test';

import { resolveWebPushTopic, sendNotification } from './push-core';

import type { PushSubscriptionInfo } from '@shared/notification-types';

function encodeBase64Url(bytes: Uint8Array): string {
	let binary = '';
	for (const byte of bytes) {
		binary += String.fromCodePoint(byte);
	}
	return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
}

async function createTestSubscription(endpoint = 'https://push.example.com/subscription/123'): Promise<PushSubscriptionInfo> {
	const keyPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
	const rawPublicKey = new Uint8Array(await crypto.subtle.exportKey('raw', keyPair.publicKey));
	const auth = crypto.getRandomValues(new Uint8Array(16));
	return {
		endpoint,
		key: encodeBase64Url(rawPublicKey),
		auth: encodeBase64Url(auth),
	};
}

describe('resolveWebPushTopic', () => {
	it('uses an explicit valid topic before the notification tag', () => {
		expect(
			resolveWebPushTopic({
				title: 'Title',
				body: 'Body',
				tag: 'fallback',
				topic: 'topic_123',
			}),
		).toBe('topic_123');
	});

	it('uses a valid notification tag when no topic is provided', () => {
		expect(resolveWebPushTopic({ title: 'Title', body: 'Body', tag: 'session-123' })).toBe('session-123');
	});

	it.each(['', 'contains spaces', 'a'.repeat(33)])('omits invalid topics without blocking delivery', (topic) => {
		expect(resolveWebPushTopic({ title: 'Title', body: 'Body', tag: 'fallback', topic })).toBeUndefined();
	});
});

describe('sendNotification', () => {
	it('sends an aes128gcm VAPID-signed request and returns SUCCESS on 201', async () => {
		const { publicKey, privateKey } = await generateVapidKeys();
		const client = createWebPushClient({ publicKey, privateKey });
		const subscription = await createTestSubscription();
		const fetchMock = vi.fn<typeof globalThis.fetch>(async () => new Response(undefined, { status: 201 }));

		const response = await sendNotification(
			client,
			subscription,
			'mailto:ops@example.com',
			JSON.stringify({ title: 'Build done' }),
			{
				title: 'Build done',
				body: 'All checks passed',
				tag: 'build-42',
				ttl: 600,
				urgency: 'high',
			},
			{ fetch: fetchMock },
		);

		expect(response.result).toBe(WebPushResult.SUCCESS);
		expect(fetchMock).toHaveBeenCalledOnce();
		const [url, init] = fetchMock.mock.calls[0]!;
		expect(url).toBe(subscription.endpoint);
		expect(init?.method).toBe('POST');
		const headers = new Headers(init?.headers);
		expect(headers.get('Content-Encoding')).toBe('aes128gcm');
		expect(headers.get('Authorization')).toMatch(/^vapid t=.+, k=.+$/u);
		expect(headers.get('TTL')).toBe('600');
		expect(headers.get('Urgency')).toBe('high');
		expect(headers.get('Topic')).toBe('build-42');
	});

	it('returns NOT_SUBSCRIBED when the push service responds with 410 Gone', async () => {
		const { publicKey, privateKey } = await generateVapidKeys();
		const client = createWebPushClient({ publicKey, privateKey });
		const subscription = await createTestSubscription();
		const fetchMock = vi.fn<typeof globalThis.fetch>(async () => new Response('Gone', { status: 410 }));

		const response = await sendNotification(
			client,
			subscription,
			'mailto:ops@example.com',
			JSON.stringify({ title: 'Ping' }),
			{ title: 'Ping', body: 'Body', tag: 'invalid tag with spaces' },
			{ fetch: fetchMock },
		);

		expect(response.result).toBe(WebPushResult.NOT_SUBSCRIBED);
		const [, init] = fetchMock.mock.calls[0]!;
		const headers = new Headers(init?.headers);
		expect(headers.get('Topic')).toBeNull();
	});

	it('returns ERROR (not NOT_SUBSCRIBED) when the push service responds with 401 or 403', async () => {
		const { publicKey, privateKey } = await generateVapidKeys();
		const client = createWebPushClient({ publicKey, privateKey });
		const subscription = await createTestSubscription();
		const fetchMock = vi.fn<typeof globalThis.fetch>(async () => new Response('Unauthorized', { status: 401 }));

		const response = await sendNotification(
			client,
			subscription,
			'mailto:ops@example.com',
			JSON.stringify({ title: 'Ping' }),
			{ title: 'Ping', body: 'Body', tag: 'ping' },
			{ fetch: fetchMock },
		);

		expect(response.result).toBe(WebPushResult.ERROR);
	});
});

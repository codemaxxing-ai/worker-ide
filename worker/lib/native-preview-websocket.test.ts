import { describe, expect, it } from 'vite-plus/test';

import { restoreNativePreviewWebSocketProtocol } from './native-preview-websocket';

function upgrade(protocol: string): Response {
	const pair = new WebSocketPair();
	return new Response(undefined, { status: 101, headers: { 'Sec-WebSocket-Protocol': protocol }, webSocket: pair[0] });
}

describe('native preview WebSocket subprotocol', () => {
	it('returns the dev adapter protocol while retaining the negotiated socket', () => {
		const response = upgrade('vite-hmr');
		const forwarded = restoreNativePreviewWebSocketProtocol(response, 'worker-ide-vite-hmr');
		expect(forwarded.status).toBe(101);
		expect(forwarded.webSocket).toBe(response.webSocket);
		expect(forwarded.headers.get('Sec-WebSocket-Protocol')).toBe('worker-ide-vite-hmr');
	});

	it('preserves production upgrades and unrelated negotiated protocols', () => {
		const response = upgrade('vite-hmr');
		expect(restoreNativePreviewWebSocketProtocol(response)).toBe(response);
		expect(restoreNativePreviewWebSocketProtocol(response, 'vite-hmr')).toBe(response);
		expect(restoreNativePreviewWebSocketProtocol(response, 'worker-ide-vite-ping')).toBe(response);
	});

	it('preserves ordinary HTTP responses', () => {
		const response = new Response('Unavailable', { status: 503 });
		expect(restoreNativePreviewWebSocketProtocol(response, 'worker-ide-vite-hmr')).toBe(response);
	});
});

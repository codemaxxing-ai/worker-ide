import { Browser, CdpConnection } from 'agents/browser';
import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { assertPreviewUrl, createPreviewBrowserTools } from './browser-tools';
import { createMockContext } from './test-helpers';

vi.mock('./network-policy', () => ({
	buildAllowedPreviewOrigins: async () => ['https://project.preview.example'],
}));

afterEach(() => vi.restoreAllMocks());

describe('preview browser boundary', () => {
	const origins = ['https://project.preview.example'];
	it('resolves relative navigation inside the project and permits an empty new tab', () => {
		expect(assertPreviewUrl('/page?x=1', origins)).toBe('https://project.preview.example/page?x=1');
		expect(assertPreviewUrl('about:blank', origins)).toBe('about:blank');
	});
	it.each([
		'https://other.preview.example/',
		'https://project.preview.example.evil.test/',
		'https://project.preview.example:444/',
		'http://project.preview.example/',
		'file:///etc/passwd',
		'javascript:alert(1)',
	])('rejects navigation outside the allowed origin: %s', (url) => {
		expect(() => assertPreviewUrl(url, origins)).toThrow('project');
	});
});

describe('preview browser reads through the SDK sandbox', () => {
	it.each([false, true])('executes browser_read with screenshot=%s', async (screenshot) => {
		const sockets = new WebSocketPair();
		sockets[0].accept();
		sockets[1].accept();
		const connection = new CdpConnection(sockets[0]);
		const target = { targetId: 'preview-tab', type: 'page', url: 'https://project.preview.example/' };
		const send = vi.spyOn(connection, 'send').mockImplementation(async (method) => {
			switch (method) {
				case 'Target.getTargets': {
					return { targetInfos: [target] };
				}
				case 'Target.getTargetInfo': {
					return { targetInfo: target };
				}
				case 'Target.attachToTarget': {
					return { sessionId: 'tab-session' };
				}
				case 'Page.captureScreenshot': {
					return { data: 'aGVsbG8=' };
				}
				case 'Runtime.evaluate': {
					return { result: { type: 'string', value: 'Rendered preview' } };
				}
				default: {
					return {};
				}
			}
		});
		vi.spyOn(Browser.prototype, 'connect').mockResolvedValue({
			name: 'preview',
			sessionId: 'browser-session',
			scope: 'test-session',
			restarted: false,
			activeTargetId: target.targetId,
			cdp: connection,
			setActiveTarget: async () => true,
			targetsInOtherScopes: async () => new Set<string>(),
			spec: async () => ({ domains: [] }),
		});
		const project = env.DurableObjectFilesystem.getByName(crypto.randomUUID());
		try {
			const output = await runInDurableObject(project, async (_instance, state) => {
				const loader: WorkerLoader = {
					get: (name, getCode) => env.LOADER.get(name, getCode),
					load: (code) => env.LOADER.get(crypto.randomUUID(), () => code),
				};
				const tools = await createPreviewBrowserTools(
					createMockContext({
						ctx: state,
						loader,
						browser: { fetch: async () => new Response() },
						requestOriginContext: { appOrigin: 'https://example.com', contentOrigin: 'https://preview.example' },
					}),
					'ask',
				);
				const read = tools.browser_read;
				if (!read?.execute) throw new Error('Expected browser_read tool');
				return read.execute({ screenshot }, { toolCallId: 'test-read', messages: [] });
			});
			expect(output).not.toHaveProperty('error');
			expect(output).toMatchObject({ status: 'completed' });
			expect(send).toHaveBeenCalledWith('Page.navigate', { url: 'https://project.preview.example/' }, expect.anything());
			expect(send).toHaveBeenCalledWith(
				screenshot ? 'Page.captureScreenshot' : 'Runtime.evaluate',
				screenshot ? undefined : expect.objectContaining({ expression: 'document.body.innerText' }),
				expect.objectContaining({ sessionId: 'tab-session' }),
			);
			expect(JSON.stringify(output)).toContain(screenshot ? 'aGVsbG8=' : 'Rendered preview');
		} finally {
			connection.disconnect();
			sockets[1].close();
		}
	});
});

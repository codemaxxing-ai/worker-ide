import { DynamicWorkerExecutor } from '@cloudflare/codemode';
import { ToolSetConnector } from '@cloudflare/codemode/ai';
import { CdpConnection } from 'agents/browser';
import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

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
	it.each<{ name: string; screenshot: boolean; navigationError?: string; readError?: string }>([
		{ name: 'reads preview text after navigation completes', screenshot: false },
		{ name: 'captures the rendered preview after navigation completes', screenshot: true },
		{ name: 'reports navigation failures instead of capturing the previous page', screenshot: true, navigationError: 'net::ERR_FAILED' },
		{ name: 'reports page evaluation errors instead of a successful read', screenshot: false, readError: 'Uncaught' },
	])('$name', async ({ screenshot, navigationError, readError }) => {
		const target = { targetId: 'preview-tab', type: 'page', url: 'https://project.preview.example/' };
		let frameChecks = 0;
		let readinessChecks = 0;
		const send = vi.spyOn(CdpConnection.prototype, 'send').mockImplementation(async (method, parameters) => {
			switch (method) {
				case 'Page.navigate': {
					if (navigationError) return { errorText: navigationError };
					return { loaderId: 'preview-navigation' };
				}
				case 'Page.getFrameTree': {
					return { frameTree: { frame: { loaderId: ++frameChecks > 1 ? 'preview-navigation' : 'previous-navigation' } } };
				}
				case 'Target.getTargets': {
					return { targetInfos: [target] };
				}
				case 'Target.getTargetInfo': {
					return { targetInfo: target };
				}
				case 'Target.attachToTarget': {
					return { sessionId: 'tab-session' };
				}
				case 'Target.createTarget': {
					return { targetId: target.targetId };
				}
				case 'Page.captureScreenshot': {
					if (readinessChecks < 2) throw new Error('Captured the previous page before the preview loaded');
					return { data: 'aGVsbG8=' };
				}
				case 'Runtime.evaluate': {
					if (
						parameters &&
						typeof parameters === 'object' &&
						'expression' in parameters &&
						parameters.expression === "document.readyState === 'complete' && Boolean(document.body)"
					)
						return { result: { type: 'boolean', value: ++readinessChecks > 1 } };
					if (readinessChecks < 2) throw new Error('Read the previous page before the preview loaded');
					if (
						readError &&
						parameters &&
						typeof parameters === 'object' &&
						'expression' in parameters &&
						parameters.expression === 'document.body.innerText'
					)
						return { exceptionDetails: { text: readError } };
					return { result: { type: 'string', value: 'Rendered preview' } };
				}
				default: {
					return {};
				}
			}
		});
		const project = env.DurableObjectFilesystem.getByName(crypto.randomUUID());
		const output = await runInDurableObject(project, async (_instance, state) => {
			const sockets = new WebSocketPair();
			sockets[1].accept();
			try {
				const loader: WorkerLoader = {
					get: (name, getCode) => env.LOADER.get(name, getCode),
					load: (code) => env.LOADER.get(crypto.randomUUID(), () => code),
				};
				const tools = await createPreviewBrowserTools(
					createMockContext({
						ctx: state,
						loader,
						browser: {
							fetch: async (_request, options) => {
								if (options?.method === 'POST') return Response.json({ sessionId: 'browser-session' });
								if (new Headers(options?.headers).get('Upgrade') === 'websocket')
									return new Response(undefined, { status: 101, webSocket: sockets[0] });
								return Response.json([]);
							},
						},
						requestOriginContext: { appOrigin: 'https://example.com', contentOrigin: 'https://preview.example' },
					}),
					'ask',
				);
				const read = tools.browser_read;
				if (!read?.execute) throw new Error('Expected browser_read tool');
				const connector = new ToolSetConnector(state, { tools });
				const description = await connector.describe();
				// oxlint-disable-next-line unicorn/no-null -- Match the network-disabled production executor.
				const executor = new DynamicWorkerExecutor({ loader, globalOutbound: null });
				const execution = await executor.execute(`const result = await tools.browser_read({ screenshot: ${screenshot} }); return result;`, [
					{
						name: connector.name(),
						fns: Object.fromEntries(
							Object.keys(description.descriptors).map((name) => [
								name,
								(input: unknown) => connector.executeTool(name, input, { executionId: 'test-browser' }),
							]),
						),
					},
				]);
				if (execution.error) throw new Error(execution.error);
				return execution.result;
			} finally {
				sockets[1].close();
			}
		});
		const expectedError = navigationError ?? readError;
		if (expectedError) {
			expect(output).toMatchObject({ status: 'error', error: expect.stringContaining(expectedError) });
			expect(send.mock.calls.map(([method]) => method)).not.toContain('Page.captureScreenshot');
			return;
		}
		expect(output).not.toHaveProperty('error');
		expect(output).toMatchObject({ status: 'completed' });
		expect(frameChecks).toBeGreaterThan(1);
		expect(readinessChecks).toBe(2);
		expect(send).toHaveBeenCalledWith('Page.navigate', { url: 'https://project.preview.example/' }, expect.anything());
		expect(send).toHaveBeenCalledWith(
			screenshot ? 'Page.captureScreenshot' : 'Runtime.evaluate',
			screenshot ? undefined : expect.objectContaining({ expression: 'document.body.innerText' }),
			expect.objectContaining({ sessionId: 'tab-session' }),
		);
		expect(JSON.stringify(output)).toContain(screenshot ? 'aGVsbG8=' : 'Rendered preview');
	});
});

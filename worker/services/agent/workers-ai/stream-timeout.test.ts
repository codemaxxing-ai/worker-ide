import { streamText, tool, wrapLanguageModel } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { z } from 'zod';

import { withStreamStartTimeout, withStreamTimeout } from './stream-timeout';

describe('provider request deadline', () => {
	afterEach(() => vi.useRealTimers());

	it('releases an aborted request and disposes a late response without awaiting transport cancellation', async () => {
		vi.useFakeTimers();
		const abort = new AbortController();
		const pending = Promise.withResolvers<{ stream: ReadableStream<string> }>();
		const request = withStreamStartTimeout(() => pending.promise, 120_000, abort.signal);
		const stopped = expect(request).rejects.toThrow('Stopped');
		abort.abort(new Error('Stopped'));
		await stopped;
		expect(vi.getTimerCount()).toBe(0);
		const cancel = vi.fn(() => new Promise<void>(() => {}));
		pending.resolve({ stream: new ReadableStream({ cancel }) });
		await Promise.resolve();
		expect(cancel).toHaveBeenCalledOnce();
	});

	it('bounds the request before any stream exists', async () => {
		vi.useFakeTimers();
		const failure = expect(withStreamStartTimeout(() => new Promise(() => {}), 120_000)).rejects.toThrow('did not respond');
		await vi.advanceTimersByTimeAsync(120_001);
		await failure;
		expect(vi.getTimerCount()).toBe(0);
	});

	it('does not dispatch an already-aborted request', async () => {
		const abort = new AbortController();
		abort.abort(new Error('Stopped'));
		const start = vi.fn(async () => ({ stream: new ReadableStream() }));
		await expect(withStreamStartTimeout(start, 120_000, abort.signal)).rejects.toThrow('Stopped');
		expect(start).not.toHaveBeenCalled();
	});
});

describe('provider stream inactivity', () => {
	afterEach(() => vi.useRealTimers());

	it('fails and cancels a provider stalled while generating tool arguments', async () => {
		vi.useFakeTimers();
		const cancel = vi.fn();
		const stream = new ReadableStream<string>({
			start(controller) {
				controller.enqueue('{"path":"/src/app.tsx","content":"');
			},
			cancel,
		});
		const reader = withStreamTimeout(stream, 120_000).getReader();
		const first = await reader.read();
		expect(first.value).toContain('/src/app.tsx');
		const failure = expect(reader.read()).rejects.toThrow('The model stopped responding');
		await vi.advanceTimersByTimeAsync(120_001);
		await failure;
		expect(cancel).toHaveBeenCalledOnce();
	});

	it('resets the deadline for each chunk and clears it after completion', async () => {
		vi.useFakeTimers();
		const { readable, writable } = new TransformStream<string>();
		const reader = withStreamTimeout(readable, 100).getReader();
		const writer = writable.getWriter();
		for (const chunk of ['first', 'second', 'third']) {
			const reading = reader.read();
			await vi.advanceTimersByTimeAsync(90);
			await writer.write(chunk);
			const next = await reading;
			expect(next.value).toBe(chunk);
		}
		const completion = reader.read();
		await writer.close();
		const completed = await completion;
		expect(completed.done).toBe(true);
		await vi.advanceTimersByTimeAsync(200);
		const finished = await reader.read();
		expect(finished.done).toBe(true);
	});

	it('propagates upstream failures and consumer cancellation', async () => {
		const failure = new Error('Provider disconnected');
		const failed = new ReadableStream({ start: (controller) => controller.error(failure) });
		await expect(withStreamTimeout(failed, 100).getReader().read()).rejects.toThrow(failure);
		const cancel = vi.fn();
		const reader = withStreamTimeout(new ReadableStream({ cancel }), 100).getReader();
		await reader.cancel('User stopped');
		expect(cancel).toHaveBeenCalledWith('User stopped');
	});

	it('aborts a pending provider read even when upstream cancellation never settles', async () => {
		vi.useFakeTimers();
		const abort = new AbortController();
		const cancel = vi.fn(() => new Promise<void>(() => {}));
		const reader = withStreamTimeout(new ReadableStream({ cancel }), 120_000, abort.signal).getReader();
		const failure = expect(reader.read()).rejects.toThrow('Stopped');
		abort.abort(new Error('Stopped'));
		await failure;
		expect(cancel).toHaveBeenCalledOnce();
		await vi.advanceTimersByTimeAsync(0);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('does not await an unresponsive provider when the consumer cancels', async () => {
		const cancel = vi.fn(() => new Promise<void>(() => {}));
		const reader = withStreamTimeout(new ReadableStream({ cancel }), 120_000).getReader();
		await expect(reader.cancel('Stopped')).resolves.toBeUndefined();
		expect(cancel).toHaveBeenCalledWith('Stopped');
	});

	it('rejects immediately when the turn was already aborted', async () => {
		const abort = new AbortController();
		abort.abort(new Error('Already stopped'));
		const cancel = vi.fn();
		const reader = withStreamTimeout(new ReadableStream({ cancel }), 120_000, abort.signal).getReader();
		await expect(reader.read()).rejects.toThrow('Already stopped');
		expect(cancel).toHaveBeenCalledOnce();
	});

	it('releases the SDK turn when stopped during unfinished tool arguments', async () => {
		const abort = new AbortController();
		const onAbort = vi.fn();
		const execute = vi.fn(async () => 'saved');
		const model = new MockLanguageModelV4({
			doStream: async () => ({
				stream: new ReadableStream({
					start(controller) {
						controller.enqueue({ type: 'tool-input-start', id: 'write-1', toolName: 'write' });
						controller.enqueue({ type: 'tool-input-delta', id: 'write-1', delta: '{"content":"unfinished' });
					},
					cancel: () => new Promise<void>(() => {}),
				}),
				warnings: [],
			}),
		});
		const result = streamText({
			model: wrapLanguageModel({
				model,
				middleware: {
					specificationVersion: 'v4',
					wrapStream: async ({ doStream, params: parameters }) => {
						const response = await doStream();
						return { ...response, stream: withStreamTimeout(response.stream, 120_000, parameters.abortSignal) };
					},
				},
			}),
			prompt: 'Write a file',
			abortSignal: abort.signal,
			tools: { write: tool({ inputSchema: z.object({ content: z.string() }), execute }) },
			onChunk: ({ chunk }) => {
				if (chunk.type === 'tool-input-delta') abort.abort();
			},
			onAbort,
		});
		await result.consumeStream();
		expect(onAbort).toHaveBeenCalledOnce();
		expect(execute).not.toHaveBeenCalled();
	});

	it('allows a tool to run longer than the provider inactivity deadline', async () => {
		const model = new MockLanguageModelV4({
			doStream: async () => ({
				stream: new ReadableStream({
					start(controller) {
						controller.enqueue({ type: 'tool-call', toolCallId: 'call-1', toolName: 'exec', input: '{}' });
						controller.enqueue({
							type: 'finish',
							finishReason: { unified: 'tool-calls', raw: undefined },
							usage: {
								inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
								outputTokens: { total: 1, text: 1, reasoning: 0 },
							},
						});
						controller.close();
					},
				}),
				warnings: [],
			}),
		});
		const result = streamText({
			model: wrapLanguageModel({
				model,
				middleware: {
					specificationVersion: 'v4',
					wrapStream: async ({ doStream }) => {
						const response = await doStream();
						return { ...response, stream: withStreamTimeout(response.stream, 20) };
					},
				},
			}),
			prompt: 'Run a command',
			tools: {
				exec: tool({
					inputSchema: z.object({}),
					execute: async () => {
						await new Promise((resolve) => setTimeout(resolve, 60));
						return 'finished';
					},
				}),
			},
		});
		await result.consumeStream();
		const results = await result.toolResults;
		expect(results[0]?.output).toBe('finished');
	});
});

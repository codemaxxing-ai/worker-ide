/** Match the dev adapter's offered protocol after the container negotiates Vite's original protocol. */
export function restoreNativePreviewWebSocketProtocol(response: Response, offeredProtocol: string | undefined): Response {
	if (!offeredProtocol?.startsWith('worker-ide-vite') || response.status !== 101 || !response.webSocket) return response;
	if (response.headers.get('Sec-WebSocket-Protocol') !== offeredProtocol.slice('worker-ide-'.length)) return response;
	const headers = new Headers(response.headers);
	headers.set('Sec-WebSocket-Protocol', offeredProtocol);
	return new Response(undefined, { status: 101, headers, webSocket: response.webSocket });
}

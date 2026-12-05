/**
 * Gzip for what the server builds per request: transcripts, the pane list,
 * pages. Nothing on the way to a phone compresses (`tailscale serve` passes
 * bytes through), and a transcript poll is 100-400 KB of JSON that gzips to
 * a third of that or less. Static assets are precompressed at build time by
 * the adapter instead, so they are not seen here.
 *
 * Streamed, not buffered: the body is piped through, so a large reply starts
 * arriving before it is all compressed.
 */

/** Below this the gzip header and the extra work cost more than they save. */
const MIN_BYTES = 1024;

/** Text the browser renders or parses. Event streams are left alone: gzip buffers them. */
const COMPRESSIBLE =
	/^(?:text\/(?:html|plain|css|javascript|markdown)|application\/(?:json|javascript|xml)|image\/svg\+xml)\b/i;

export function acceptsGzip(header: string | null): boolean {
	if (!header) return false;
	return header.split(',').some((part) => {
		const [name, ...params] = part.trim().split(';');
		if (name.trim().toLowerCase() !== 'gzip') return false;
		const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
		return q === undefined || Number(q.slice(2)) > 0;
	});
}

export function shouldCompress(request: Request, response: Response): boolean {
	if (request.method === 'HEAD' || response.status !== 200 || !response.body) return false;
	if (response.headers.has('content-encoding')) return false;
	const type = response.headers.get('content-type') ?? '';
	if (!COMPRESSIBLE.test(type)) return false;
	// Most routes build `new Response(string)` with no length, and knowing it would
	// mean buffering the body: an unknown length is compressed, and a few bytes
	// wasted on a tiny reply is the cost.
	const length = response.headers.get('content-length');
	if (length !== null && Number(length) < MIN_BYTES) return false;
	return acceptsGzip(request.headers.get('accept-encoding'));
}

export function compress(request: Request, response: Response): Response {
	if (!shouldCompress(request, response)) return response;
	const headers = new Headers(response.headers);
	headers.delete('content-length');
	headers.set('content-encoding', 'gzip');
	headers.append('vary', 'accept-encoding');
	return new Response(response.body!.pipeThrough(new CompressionStream('gzip')), {
		status: response.status,
		statusText: response.statusText,
		headers
	});
}

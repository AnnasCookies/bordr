/**
 * The browser half of the question trace, off unless
 * `localStorage['bordr.trace'] === '1'`. Lines go to the console as
 * `bordr-trace {json}`; `fp` matches the server's BORDR_TRACE fingerprint.
 */
export function traceOn(): boolean {
	try {
		return localStorage.getItem('bordr.trace') === '1';
	} catch {
		return false;
	}
}

async function fp(identity: string): Promise<string> {
	if (!identity || !crypto.subtle) return '';
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity));
	return [...new Uint8Array(digest).slice(0, 4)]
		.map((b) => b.toString(16).padStart(2, '0'))
		.join('');
}

export function clientTrace(event: string, data: Record<string, unknown>, identity = ''): void {
	if (!traceOn()) return;
	const t = Date.now();
	void fp(identity).then((picker) =>
		console.debug('bordr-trace ' + JSON.stringify({ t, event, picker, ...data }))
	);
}

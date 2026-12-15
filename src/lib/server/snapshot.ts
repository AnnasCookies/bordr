import { extractStatusLines } from './status';

/** Lines that are pure TUI furniture — rules, box borders, prompt chrome. */
const CHROME = /^[\s─═━┄┈╌╍_=-]{4,}$|^[╭╰│┌└├┤┬┴┼▔▁]+/;

/**
 * Clean a terminal snapshot for chat-style display: drop horizontal rules
 * and box chrome, drop the status footer (it renders in the header
 * instead), and collapse blank runs. The text stays text — this is a
 * tidy-up, not a parser.
 */
export function cleanSnapshot(visible: string): string {
	const status = new Set(extractStatusLines(visible, 32));
	const kept: string[] = [];
	let blanks = 0;
	for (const line of visible.split('\n')) {
		const trimmed = line.trim().replace(/\s{2,}/g, '  ');
		if (/^[\s\u2800\u200b]*$/.test(trimmed)) {
			blanks++;
			if (blanks <= 1) kept.push('');
			continue;
		}
		if (CHROME.test(trimmed)) continue;
		if (status.has(trimmed)) continue;
		blanks = 0; // reset only on KEPT lines, so drops cannot split a blank run
		kept.push(line.trimEnd());
	}
	return kept.join('\n').trim();
}

// A new Codex pane can sit at the welcome prompt before a transcript exists.
// Require the whole screen shape so warnings and real output stay visible.
export function codexWelcome(snapshot: string): boolean {
	const rows = snapshot
		.split('\n')
		.map((row) => row.trim())
		.filter(Boolean);
	if (rows.at(-1) === '← for agents · ? for shortcuts') rows.pop();
	return (
		rows.length === 3 &&
		/^>_ OpenAI Codex \(v[\d.]+\)$/.test(rows[0]) &&
		/^(?:~|\/|[A-Za-z]:[\\/])/.test(rows[1]) &&
		rows[2] === '› Ask Codex to do anything'
	);
}

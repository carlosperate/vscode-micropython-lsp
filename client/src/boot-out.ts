/**
 * Which board this is, when the workspace is the board.
 *
 * CircuitPython writes `boot_out.txt` to CIRCUITPY at every boot, and its
 * `Board ID` is exactly the key our CircuitPython targets are named after, so
 * opening the drive is the whole of the detection: no USB, no device extension,
 * and it reads the same in the browser as on desktop.
 */

import { AUTO_TARGET, type Catalogue, findTarget } from './target';

/** At the root of the drive. Absent on every MicroPython board, which is the point. */
export const BOOT_OUT = 'boot_out.txt';

/** Every CircuitPython target is its board id under this prefix. */
const CIRCUITPYTHON = 'circuitpython';

/**
 * The `Board ID` line, which is written without a space after the colon and is
 * read tolerantly anyway: this file is a firmware artefact and its exact spacing
 * is not a promise anyone made.
 */
export function boardIdFrom(text: string): string | undefined {
	for (const line of text.split(/\r?\n/)) {
		const match = /^\s*board\s*id\s*:\s*(\S+)\s*$/i.exec(line);
		if (match) return match[1];
	}
	return undefined;
}

/**
 * What the file says, in the three states that need different answers.
 *
 * `unknown` and `unnamed` both mean "no target", and collapsing them is a bug:
 * a board id we do not ship is a positive statement that the drive is not what
 * we adopted, while a missing line is what a file being rewritten looks like.
 * One has to drop the adopted board and the other must not.
 */
export type BoardReading =
	| { readonly kind: 'board'; readonly target: string }
	| { readonly kind: 'unknown'; readonly boardId: string }
	| { readonly kind: 'unnamed' };

export function readBoard(catalogue: Catalogue, text: string): BoardReading {
	const boardId = boardIdFrom(text);
	if (!boardId) return { kind: 'unnamed' };
	const id = `${CIRCUITPYTHON}/${boardId}`;
	return findTarget(catalogue, id) ? { kind: 'board', target: id } : { kind: 'unknown', boardId };
}

/** What a detection is allowed to do about the target the user has configured. */
export type Detection =
	/** Analyse against the detected board, writing nothing: the setting stays `auto`. */
	| { readonly kind: 'adopt'; readonly target: string }
	/** The user chose a different board. Only they can change it. */
	| { readonly kind: 'ask'; readonly detected: string; readonly configured: string }
	| { readonly kind: 'nothing' };

/**
 * The whole policy, as one decision over three facts.
 *
 * `auto` means "work it out", so a detected board is simply adopted. Anything
 * else is a choice, and a choice is never overridden, only asked about.
 */
export function decideDetection(options: {
	configured: string;
	detected: string | undefined;
	suppressed: boolean;
}): Detection {
	const { configured, detected, suppressed } = options;
	if (!detected || detected === configured) return { kind: 'nothing' };
	if (configured === AUTO_TARGET) return { kind: 'adopt', target: detected };
	return suppressed ? { kind: 'nothing' } : { kind: 'ask', detected, configured };
}

import { describe, expect, it } from 'vitest';

import { boardIdFrom, decideDetection, readBoard } from '../client/src/boot-out';
import type { Catalogue } from '../client/src/target';

/** A real file, from a Pico W running CircuitPython 9. */
const REAL = [
	'Adafruit CircuitPython 9.0.0 on 2024-03-19; Raspberry Pi Pico W with rp2040',
	'Board ID:raspberry_pi_pico_w',
	'UID:E661640843992D2F',
	'',
].join('\r\n');

const catalogue: Catalogue = {
	targets: [
		{ id: 'auto', label: 'MicroPython (no board selected)', layers: [] },
		{ id: 'microbit', label: 'BBC micro:bit', layers: [] },
		{ id: 'circuitpython/raspberry_pi_pico_w', label: 'CircuitPython: Raspberry Pi Pico W', layers: [] },
	],
};

describe('boardIdFrom', () => {
	it('reads the id out of a real boot_out.txt', () => {
		// CRLF, because the file is written by a board onto a FAT volume.
		expect(boardIdFrom(REAL)).toBe('raspberry_pi_pico_w');
	});

	it('tolerates the spacing, which no one promised', () => {
		expect(boardIdFrom('Board ID: raspberry_pi_pico_w')).toBe('raspberry_pi_pico_w');
		expect(boardIdFrom('board id:raspberry_pi_pico_w')).toBe('raspberry_pi_pico_w');
	});

	it('answers nothing for a file with no board in it', () => {
		// A MicroPython board has no `boot_out.txt` at all, but an empty or
		// truncated one is what a half-written drive looks like.
		expect(boardIdFrom('')).toBeUndefined();
		expect(boardIdFrom('Adafruit CircuitPython 9.0.0 on 2024-03-19')).toBeUndefined();
		expect(boardIdFrom('Board ID:')).toBeUndefined();
	});
});

describe('readBoard', () => {
	it('maps a board id onto its catalogue target', () => {
		expect(readBoard(catalogue, REAL)).toEqual({ kind: 'board', target: 'circuitpython/raspberry_pi_pico_w' });
	});

	// The distinction the caller acts on: a board we do not ship is the drive
	// saying it is something else, so an adopted board has to be dropped, while
	// a file with no `Board ID` line yet is one mid-write and means nothing.
	it('separates a board it does not ship from a file that names none', () => {
		expect(readBoard(catalogue, 'Board ID:some_board_from_2027')).toEqual({
			kind: 'unknown',
			boardId: 'some_board_from_2027',
		});
		expect(readBoard(catalogue, 'Adafruit CircuitPython 9.0.0')).toEqual({ kind: 'unnamed' });
		expect(readBoard(catalogue, '')).toEqual({ kind: 'unnamed' });
	});

	it('only ever answers with a CircuitPython target', () => {
		// The prefix is fixed, so a `Board ID` colliding with a target outside the
		// CircuitPython namespace cannot select it. Only CircuitPython writes this
		// file, so a board id naming one of the others is a coincidence, not a board.
		expect(readBoard(catalogue, 'Board ID:microbit').kind).toBe('unknown');
		expect(readBoard(catalogue, 'Board ID:auto').kind).toBe('unknown');
	});
});

const PICO_W = 'circuitpython/raspberry_pi_pico_w';
const PICO_2W = 'circuitpython/raspberry_pi_pico2_w';

describe('decideDetection', () => {
	it('adopts a detected board while the setting is still auto', () => {
		// In memory. Writing would either pin one board into every other project
		// or drop a file onto the drive, which reloads the running program.
		expect(decideDetection({ configured: 'auto', detected: PICO_W, suppressed: false })).toEqual({
			kind: 'adopt',
			target: PICO_W,
		});
	});

	it('asks rather than overriding a board the user chose', () => {
		expect(decideDetection({ configured: PICO_2W, detected: PICO_W, suppressed: false })).toEqual({
			kind: 'ask',
			detected: PICO_W,
			configured: PICO_2W,
		});
	});

	it('stays quiet once asked to stop for this board here', () => {
		expect(decideDetection({ configured: PICO_2W, detected: PICO_W, suppressed: true })).toEqual({
			kind: 'nothing',
		});
	});

	it('says nothing when the choice and the drive already agree', () => {
		// Including the case where the user picked the board detection would have.
		expect(decideDetection({ configured: PICO_W, detected: PICO_W, suppressed: false })).toEqual({
			kind: 'nothing',
		});
	});

	it('says nothing when there is no board to report', () => {
		// A board we ship no stubs for reaches here as `undefined`, and an
		// unrecognised board is not a reason to interrupt anyone.
		expect(decideDetection({ configured: PICO_2W, detected: undefined, suppressed: false })).toEqual({
			kind: 'nothing',
		});
		expect(decideDetection({ configured: 'auto', detected: undefined, suppressed: false })).toEqual({
			kind: 'nothing',
		});
	});
});

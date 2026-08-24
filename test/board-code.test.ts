import { describe, expect, it } from 'vitest';

import { importsBoardModule } from '../client/src/board-code';

/**
 * The guard that stops us telling a desktop Python user to turn off the engine
 * that is right for them.
 */
describe('importsBoardModule', () => {
	it('recognises both import forms', () => {
		expect(importsBoardModule('from microbit import display\n')).toBe(true);
		expect(importsBoardModule('import machine\n')).toBe(true);
		expect(importsBoardModule('from board import LED\n')).toBe(true);
		expect(importsBoardModule('import machine.uart\n')).toBe(true);
		expect(importsBoardModule('from machine.uart import UART\n')).toBe(true);
	});

	// Not first in the list, which is where searching for the name went wrong:
	// the earlier check only looked just after the `import` keyword.
	it('finds a board module anywhere in a multiple import', () => {
		expect(importsBoardModule('import os, machine\n')).toBe(true);
		expect(importsBoardModule('import sys, board as b\n')).toBe(true);
		expect(importsBoardModule('import machine as m\n')).toBe(true);
	});

	it('says no to a desktop Python file', () => {
		const desktop = 'import os\nimport sys\nfrom pathlib import Path\nimport requests\n';
		expect(importsBoardModule(desktop)).toBe(false);
	});

	// The whole list is names no laptop program has, so a shared one must not
	// creep in: `time` and `os` exist on a board too and prove nothing.
	it('is not fooled by a name that merely contains one', () => {
		expect(importsBoardModule('import machinery\n')).toBe(false);
		expect(importsBoardModule('from boardgame import Deck\n')).toBe(false);
		expect(importsBoardModule('import neopixel_spi_thing\n')).toBe(false);
	});

	// An import statement, not the name appearing somewhere. Each of these was a
	// false answer before this read the statements.
	it('ignores anything that is not a finished import statement', () => {
		expect(importsBoardModule('from machine impor x\n')).toBe(false);
		expect(importsBoardModule('from machine\n')).toBe(false);
		expect(importsBoardModule('# import machine\n')).toBe(false);
		expect(importsBoardModule('import os  # from machine import Pin\n')).toBe(false);
		expect(importsBoardModule('# machine learning notes\nprint("board")\n')).toBe(false);
	});

	// A docstring showing example code is the one place a string can put a line
	// that looks exactly like an import at the left margin.
	it('ignores example code inside a docstring', () => {
		expect(importsBoardModule('DOC = """\nimport machine\n"""\n')).toBe(false);
		expect(importsBoardModule("DOC = '''\nfrom board import LED\n'''\n")).toBe(false);
	});

	// `board.py` beside the file is the project's own, not CircuitPython's.
	it('ignores a relative import of a local module with the same name', () => {
		expect(importsBoardModule('from . import board\n')).toBe(false);
		expect(importsBoardModule('from .board import thing\n')).toBe(false);
	});

	it('finds an import further down the file, and one indented in a function', () => {
		expect(importsBoardModule('import os\n\ndef go():\n    pass\n\nimport board\n')).toBe(true);
		expect(importsBoardModule('def go():\n    import machine\n')).toBe(true);
	});
});

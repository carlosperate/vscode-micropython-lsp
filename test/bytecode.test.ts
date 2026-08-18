import { describe, expect, it } from 'vitest';

import { bytecodeStubs } from '../client/src/bytecode';
import type { WorkspaceScan } from '../client/src/scan';

const scan = (bytecode: string[], files: string[] = []): WorkspaceScan => ({ files, bytecode, unreadable: [] });

// Bytecode carries nothing a parser can read, so the only honest answer for a
// compiled library is its name and `Any` members. These cases are what keeps
// that from becoming either an error or a lie about the user's own source.
describe('bytecodeStubs', () => {
	it('seeds one stub per compiled library, beside where it was found', () => {
		// `lib/` is an import root, so a `.pyi` there is what makes the bare-name
		// import resolve.
		expect(Object.keys(bytecodeStubs(scan(['lib/neopixel.mpy']), '/workspace'))).toEqual([
			'/workspace/lib/neopixel.pyi',
		]);
	});

	it('makes members Any rather than an error', () => {
		// An empty stub resolves the import and then errors on every member, which
		// trades one red line for many. Module `__getattr__` is the whole fix.
		const stub = bytecodeStubs(scan(['lib/neopixel.mpy']), '/workspace')['/workspace/lib/neopixel.pyi'];
		expect(stub).toContain('def __getattr__(name: str) -> Any: ...');
	});

	it('keeps a package importable through its parts', () => {
		// Adafruit ships packages as directories of `.mpy`, so `__init__` has to be
		// stubbed like any other file or the package resolves to nothing.
		const pkg = scan(['lib/bus_device/__init__.mpy', 'lib/bus_device/i2c_device.mpy']);
		expect(Object.keys(bytecodeStubs(pkg, '/workspace'))).toEqual([
			'/workspace/lib/bus_device/__init__.pyi',
			'/workspace/lib/bus_device/i2c_device.pyi',
		]);
	});

	it('never shadows a library that ships its own source', () => {
		// A stub outranks a `.py` in the same folder, so stubbing here would hide
		// the real types the mirror is already supplying for that file.
		expect(bytecodeStubs(scan(['lib/ssd1306.mpy'], ['lib/ssd1306.py']), '/workspace')).toEqual({});
	});

	it('stubs a compiled library whose name collides only outside lib/', () => {
		// Both are the module `ssd1306` and the execution root wins, so this stub is
		// dead weight rather than a shadow. Kept because the device resolves the same
		// way: `sys.path` is `['', '/lib']`, and the root file is what runs.
		expect(Object.keys(bytecodeStubs(scan(['lib/ssd1306.mpy'], ['ssd1306.py']), '/workspace'))).toEqual([
			'/workspace/lib/ssd1306.pyi',
		]);
	});

	it('stubs a compiled library at the workspace root', () => {
		// The execution root is an import root, so a hand-compiled module beside
		// `code.py` imports by bare name on the device and has to here too.
		expect(Object.keys(bytecodeStubs(scan(['own.mpy']), '/workspace'))).toEqual(['/workspace/own.pyi']);
	});
});

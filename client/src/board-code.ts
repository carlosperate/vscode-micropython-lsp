/**
 * Whether a Python file was written for a board.
 *
 * Used to decide whether this project is board work at all, so a false positive
 * analyses ordinary Python against a board's modules and a false negative leaves
 * a real board project with no completions.
 */

/**
 * Modules a board's firmware provides. `time` and `os` are absent: they exist on
 * a board too and say nothing.
 *
 * The CircuitPython names break that rule knowingly: Blinka ships them for
 * CPython on a Raspberry Pi, but `board` is in almost every CircuitPython
 * program and nothing else is, so dropping it costs that whole flavour.
 */
const BOARD_IMPORTS = [
	// MicroPython firmware and ports.
	'machine', 'micropython', 'umachine', 'esp', 'esp32', 'rp2', 'pyb', 'stm',
	'samd', 'webrepl', 'webrepl_setup', 'mip', 'espnow', 'aioespnow',
	'espflash', 'upysh', 'umqtt',

	// MicroPython's `u`-prefixed standard library.
	'uarray', 'uasyncio', 'ubinascii', 'ubluetooth', 'ucollections', 'ucryptolib',
	'uctypes', 'uerrno', 'uhashlib', 'uheapq', 'uio', 'uos', 'uplatform', 'urandom',
	'ure', 'urequests', 'uselect', 'usocket', 'ussl', 'ustruct', 'usys', 'utime',
	'uwebsocket', 'uzlib',

	// micro:bit.
	'microbit', 'radio', 'speech', 'love',

	// CircuitPython
	'board', 'digitalio', 'analogio', 'busio', 'pulseio', 'pwmio', 'bitbangio',
	'microcontroller',
];

/**
 * The top-level modules a file imports.
 *
 * Reads import statements rather than searching for names, which matched
 * `from machine impor x`, a bare `from machine` and example code in a docstring,
 * while missing `import os, machine`. Not a Python parser and does not need to
 * be: it decides whether to offer advice, not what anything resolves to.
 */
export function importedModules(source: string): Set<string> {
	const found = new Set<string>();
	// The one place a line inside a string starts at the left margin.
	const code = source.replace(/'''[\s\S]*?'''|"""[\s\S]*?"""/g, '');

	for (const line of code.split('\n')) {
		const plain = /^[^\S\n]*import\s+(.+)$/.exec(line);
		if (plain) {
			for (const part of plain[1].split(',')) {
				const name = /^\s*([A-Za-z_]\w*)/.exec(part)?.[1];
				if (name) found.add(name);
			}
			continue;
		}
		// `import` is required, so a half-typed line is not one yet. A leading dot
		// is relative, which means a file in the project rather than a board module.
		const from = /^[^\S\n]*from\s+([A-Za-z_][\w.]*)\s+import\b/.exec(line);
		if (from) found.add(from[1].split('.')[0]);
	}
	return found;
}

export function importsBoardModule(source: string): boolean {
	const imported = importedModules(source);
	return BOARD_IMPORTS.some((name) => imported.has(name));
}

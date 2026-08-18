/**
 * What a compiled library can still be told about, which is its name.
 *
 * `circup` installs `.mpy` by default and pyright can read none of it, so an
 * opaque stub per file answers `Any` rather than "no such module".
 */

import type { WorkspaceScan } from './scan';

/**
 * Says nothing, on purpose. An *empty* stub resolves the import and then errors
 * on every member, which trades one red line for many; module `__getattr__` is
 * what makes the members `Any`. Measured in a real workbench, both ways.
 */
const OPAQUE_STUB = 'from typing import Any\n\ndef __getattr__(name: str) -> Any: ...\n';

/**
 * One stub per compiled library, seeded beside the file it stands for so each
 * resolves as the real module would. A `.mpy` beside its own source is skipped,
 * because a stub outranks a `.py` in the same folder, which is also why one
 * arriving later stays hidden until the next start.
 */
export function bytecodeStubs(scan: WorkspaceScan, root: string): Record<string, string> {
	const sourced = new Set(scan.files.map(withoutExtension));
	const stubs: Record<string, string> = {};
	for (const path of scan.bytecode) {
		const stem = withoutExtension(path);
		if (!sourced.has(stem)) stubs[`${root}/${stem}.pyi`] = OPAQUE_STUB;
	}
	return stubs;
}

function withoutExtension(path: string): string {
	return path.slice(0, path.lastIndexOf('.'));
}

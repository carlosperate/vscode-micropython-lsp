import { describe, expect, it } from 'vitest';

import { createUriMap, SERVER_ROOT } from '../client/src/uri-map';

// The mirror's whole correctness rests on this pair, and a gap in it is silent:
// the server keeps answering, just about a file that does not exist.
describe('createUriMap, virtual workspace', () => {
	const map = createUriMap('memfs:/welcome');

	it('transplants a workspace file onto the server root', () => {
		expect(map.toServerUri('memfs:/welcome/main.py')).toBe(`${SERVER_ROOT}/main.py`);
	});

	it('keeps nested directories', () => {
		expect(map.toServerUri('memfs:/welcome/lib/util.py')).toBe(`${SERVER_ROOT}/lib/util.py`);
	});

	it('maps the workspace root itself', () => {
		expect(map.toServerUri('memfs:/welcome')).toBe(SERVER_ROOT);
		expect(map.toWorkspaceUri(SERVER_ROOT)).toBe('memfs:/welcome');
	});

	it('round-trips', () => {
		for (const uri of ['memfs:/welcome/main.py', 'memfs:/welcome/pkg/__init__.py', 'memfs:/welcome']) {
			expect(map.toWorkspaceUri(map.toServerUri(uri)!)).toBe(uri);
		}
	});

	it('refuses a URI outside the workspace', () => {
		expect(map.toServerUri('memfs:/other/main.py')).toBeUndefined();
		expect(map.toServerUri('idbfs:/welcome/main.py')).toBeUndefined();
	});

	it('refuses a sibling that merely starts with the root', () => {
		// The prefix bug: 'memfs:/welcome-old' is not inside 'memfs:/welcome'.
		expect(map.toServerUri('memfs:/welcome-old/main.py')).toBeUndefined();
	});

	it('matches a virtual root exactly, since that namespace is ours', () => {
		// Only `file:` folds case. A provider is free to serve both spellings.
		expect(map.toServerUri('memfs:/Welcome/main.py')).toBeUndefined();
	});

	it('leaves server URIs outside the server root alone', () => {
		// Go-to-definition into a stub answers with the typeshed root, which is a
		// real server path and must not be rewritten into the workspace.
		expect(map.toWorkspaceUri('file:///typeshed/stdlib/builtins.pyi')).toBeUndefined();
		expect(map.toWorkspaceUri(`${SERVER_ROOT}-other/main.py`)).toBeUndefined();
	});

	it('preserves each scheme\'s own escaping', () => {
		// Only the suffix moves, so nothing re-encodes and the round trip is exact.
		expect(map.toServerUri('memfs:/welcome/my%20folder/main.py')).toBe(`${SERVER_ROOT}/my%20folder/main.py`);
		expect(map.toWorkspaceUri(`${SERVER_ROOT}/my%20folder/main.py`)).toBe('memfs:/welcome/my%20folder/main.py');
	});
});

describe('createUriMap, root shapes', () => {
	it('tolerates a trailing slash on the workspace root', () => {
		expect(createUriMap('memfs:/welcome/').toServerUri('memfs:/welcome/main.py')).toBe(`${SERVER_ROOT}/main.py`);
	});

	it('handles a whole-scheme root', () => {
		const map = createUriMap('idbfs:/');
		expect(map.toServerUri('idbfs:/main.py')).toBe(`${SERVER_ROOT}/main.py`);
		expect(map.toWorkspaceUri(`${SERVER_ROOT}/main.py`)).toBe('idbfs:/main.py');
	});

	it('handles a root with an authority', () => {
		const map = createUriMap('vscode-vfs://github/user/repo');
		expect(map.toServerUri('vscode-vfs://github/user/repo/main.py')).toBe(`${SERVER_ROOT}/main.py`);
		expect(map.toWorkspaceUri(`${SERVER_ROOT}/main.py`)).toBe('vscode-vfs://github/user/repo/main.py');
	});
});

describe('createUriMap, file workspace', () => {
	// Desktop. A real path is transplanted like any other, because the engine
	// never reaches a real filesystem and so gains nothing from seeing one.
	const map = createUriMap('file:///home/me/proj');

	it('transplants onto the server root', () => {
		expect(map.serverRoot).toBe(SERVER_ROOT);
		expect(map.toServerUri('file:///home/me/proj/main.py')).toBe(`${SERVER_ROOT}/main.py`);
	});

	it('leaves a path the server owns alone', () => {
		expect(map.toWorkspaceUri('file:///typeshed/stdlib/builtins.pyi')).toBeUndefined();
	});

	// Legal names on macOS and Linux, and the engine throws on both rather than
	// skipping, so the map refuses them and the mirror logs the skip.
	it.each(['file:///home/me/proj/od%3Ad.py', 'file:///home/me/proj/we%3Aird/main.py'])(
		'refuses a name the engine cannot key on (%s)',
		(uri) => {
			expect(map.toServerUri(uri)).toBeUndefined();
		}
	);

	it('leaves a document outside the workspace to its caller', () => {
		// `code2Protocol` falls back to the original, as it always did.
		expect(map.toServerUri('file:///home/me/scratch/notes.py')).toBeUndefined();
	});

	// The bug this uniformity removes: a Windows root carries a drive letter, and
	// the engine's filesystem refuses any path component holding a colon, so
	// passing one through failed `initialize` with ENOENT and nothing analysed.
	it.each([
		['a drive letter', 'file:///c%3A/dev/proj'],
		['an unencoded drive letter', 'file:///c:/dev/proj'],
		['a UNC share', 'file://host/share/proj'],
	])('transplants %s as well', (_name, root) => {
		expect(createUriMap(root).serverRoot).toBe(SERVER_ROOT);
		expect(createUriMap(root).toServerUri(`${root}/main.py`)).toBe(`${SERVER_ROOT}/main.py`);
	});

	// Dropping the second spelling reads as "no IntelliSense in this one file".
	it('matches a `file:` root whatever case the document arrives in', () => {
		const mixed = createUriMap('file:///c%3A/Dev/Proj');
		expect(mixed.toServerUri('file:///c%3A/dev/proj/main.py')).toBe(`${SERVER_ROOT}/main.py`);
		expect(mixed.toServerUri('file:///C%3A/DEV/PROJ/main.py')).toBe(`${SERVER_ROOT}/main.py`);
	});

	it('keeps the file\'s own spelling below the root', () => {
		const mixed = createUriMap('file:///c%3A/Dev/Proj');
		expect(mixed.toServerUri('file:///c%3A/dev/proj/lib/MyDriver.py')).toBe(`${SERVER_ROOT}/lib/MyDriver.py`);
	});

	it('still refuses a sibling that merely starts with the root, folded', () => {
		expect(map.toServerUri('file:///home/me/PROJ-old/main.py')).toBeUndefined();
	});

	it('round-trips a Windows path needing escaping', () => {
		const windows = createUriMap('file:///c%3A/dev/proj');
		const uri = 'file:///c%3A/dev/proj/my%20folder/main.py';
		expect(windows.toWorkspaceUri(windows.toServerUri(uri)!)).toBe(uri);
	});
});

/**
 * One identity per file: the URI VS Code owns, and the URI the server sees.
 *
 * Pyright's browser build is backed by an in-memory filesystem and reaches no
 * real one, so every workspace is transplanted onto one `file:` root, whatever
 * scheme or platform it came from. A real path buys the engine nothing.
 *
 * Strings rather than `vscode.Uri`, so it is unit-testable in Node. Only the
 * suffix ever moves, which leaves each scheme's own escaping untouched.
 */

/**
 * Not `file:///`. The embedded typeshed lives at `file:///typeshed` in the same
 * VFS, and a workspace rooted at `/` would swallow all 5,407 stubs as user code.
 */
export const SERVER_ROOT = 'file:///workspace';

/** Encoded or not: the engine decodes before it keys on the path. */
const COLON = /:|%3[Aa]/;

export interface UriMap {
	/** The root to report as the client's workspace folder. */
	readonly serverRoot: string;
	/** `undefined` when the URI is outside the workspace, so callers can leave it alone. */
	toServerUri(workspaceUri: string): string | undefined;
	/** `undefined` for anything the server owns itself, typeshed above all. */
	toWorkspaceUri(serverUri: string): string | undefined;
}

export function createUriMap(workspaceRoot: string, serverRoot: string = SERVER_ROOT): UriMap {
	const workspace = trimSlash(workspaceRoot);
	const server = trimSlash(serverRoot);
	// Windows and macOS filesystems fold case, so one file can arrive under two
	// spellings. The server root is ours and always spelled one way.
	const ignoreCase = workspace.startsWith('file:');
	return {
		serverRoot: server,
		toServerUri: (uri) => {
			const mapped = rebase(uri, workspace, server, ignoreCase);
			// The engine's filesystem refuses a colon in any path component, and
			// `pyright/createFile` throws rather than skipping the file.
			return mapped && COLON.test(mapped.slice(server.length)) ? undefined : mapped;
		},
		toWorkspaceUri: (uri) => rebase(uri, server, workspace),
	};
}

function rebase(uri: string, from: string, to: string, ignoreCase = false): string | undefined {
	const trimmed = trimSlash(uri);
	// Compared folded, sliced unfolded, so the suffix keeps its own spelling.
	const probe = ignoreCase ? trimmed.toLowerCase() : trimmed;
	const prefix = ignoreCase ? from.toLowerCase() : from;
	if (probe === prefix) return to;
	// The `/` matters: 'memfs:/welcome-old' is not inside 'memfs:/welcome'.
	if (!probe.startsWith(`${prefix}/`)) return undefined;
	return to + trimmed.slice(from.length);
}

const trimSlash = (uri: string) => (uri.endsWith('/') ? uri.slice(0, -1) : uri);

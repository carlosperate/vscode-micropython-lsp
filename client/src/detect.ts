import {
	ConfigurationTarget,
	Disposable,
	ExtensionContext,
	FileSystemError,
	Memento,
	RelativePattern,
	Uri,
	window,
	workspace,
} from 'vscode';

import { BOOT_OUT, decideDetection, readBoard } from './boot-out';
import { isEnabled, readTarget, SECTION, TARGET_KEY } from './config';
import { logger } from './log';
import { AUTO_TARGET, type Catalogue, findTarget, loadCatalogue, type ReadStub } from './target';
import { boardName, boardPhrase } from './target-pick';

/**
 * The board the drive says it is, held in memory and never written.
 *
 * Writing it would either pin one board into every other project or drop a file
 * onto CIRCUITPY, which makes the board reload the program it is running. So
 * `auto` stays `auto` in the settings and this is what the rest of the extension
 * analyses against, which is why nothing may read `readTarget()` directly.
 */

/** Suppressed prompts, keyed by folder *and* board: every board mounts at the same path. */
const SUPPRESSED = 'detect.dismissed';

let detected: string | undefined;
let store: Memento | undefined;
/** One prompt at a time: a single save can arrive as create and then change. */
let asking = false;

/**
 * The target to analyse against: the setting, unless it is `auto` and a board
 * announced itself. Every reader goes through this or they disagree.
 */
export function effectiveTarget(): string {
	const configured = readTarget();
	return configured === AUTO_TARGET && detected ? detected : configured;
}

/** What was detected, for the status bar to name. Not necessarily what is in force. */
export function detectedBoard(): string | undefined {
	return detected;
}

/** Drop the adopted board, reporting whether that changed what is analysed. */
function forget(why: string): boolean {
	if (detected === undefined) return false;
	logger.info(`${why}; back to the "${AUTO_TARGET}" target`);
	const wasInForce = readTarget() === AUTO_TARGET;
	detected = undefined;
	return wasInForce;
}

export function initDetection(context: ExtensionContext): void {
	store = context.globalState;
}

/**
 * Read the drive, decide, act, and say whether the answer moved. Awaited before
 * the first session starts, or opening a CIRCUITPY folder boots a worker on
 * `auto` and immediately rebuilds on the board.
 */
export async function detectBoard(read: ReadStub): Promise<boolean> {
	const folder = workspace.workspaceFolders?.[0];
	// Switched off means switched off: nothing to analyse, so nothing to ask about.
	if (!folder || !isEnabled()) return false;

	// Everything below crosses an await, and the module-level `detected` outlives
	// them all, so a read that started under the previous root must not land in
	// the new one. `AnalysisSession` has the same hazard and the same answer.
	const here = folder.uri.toString();
	const moved = () => workspace.workspaceFolders?.[0]?.uri.toString() !== here;

	const text = await readBootOut(folder.uri);
	if (text === null || moved()) return false;
	// The drive went away, or was never CircuitPython. Anything adopted from it
	// has to go with it, or the editor keeps analysing against an absent board.
	if (text === undefined) return forget(`${BOOT_OUT} is gone`);

	let catalogue: Catalogue;
	try {
		catalogue = await loadCatalogue(read);
	} catch (error) {
		logger.warn(`could not read the board list to match ${BOOT_OUT}: ${String(error)}`);
		return false;
	}
	if (moved()) return false;

	const reading = readBoard(catalogue, text);
	// A file with no `Board ID` line at all is one being written, so it says
	// nothing about the drive and nothing is concluded from it.
	if (reading.kind === 'unnamed') return false;
	// A board id we do not ship is a different matter: the drive has positively
	// said it is something else, so whatever was adopted from it is now wrong.
	if (reading.kind === 'unknown') {
		logger.info(`${BOOT_OUT} names "${reading.boardId}", which this version has no stubs for`);
		return forget(`${BOOT_OUT} names a board with no stubs here`);
	}
	const found = reading.target;

	// Remembered whatever the decision is. Recording it only when it is adopted
	// loses the board for anyone who has the same one pinned and later switches
	// back to `auto`, which would then analyse on the bare standard library with
	// the drive still plugged in.
	const changed = detected !== found && readTarget() === AUTO_TARGET;
	detected = found;

	const decision = decideDetection({
		configured: readTarget(),
		detected: found,
		suppressed: isSuppressed(folder.uri, found),
	});

	if (decision.kind === 'adopt') {
		if (!changed) return false;
		logger.info(`${BOOT_OUT}: analysing as "${decision.target}"; the board setting is still "${AUTO_TARGET}"`);
		// Every time the answer moves, which `changed` above already means: once on
		// opening the folder, and again whenever a different board turns up. No
		// button, because nothing was configured and there is nothing to do; the
		// status bar keeps the same fact for as long as it is true.
		const label = findTarget(catalogue, decision.target)?.label ?? decision.target;
		void window.showInformationMessage(`Auto mode: using a ${boardPhrase(label)}.`);
		return true;
	}

	if (decision.kind === 'ask' && !asking) {
		const label = (id: string) => findTarget(catalogue, id)?.label ?? id;
		// Never awaited: a notification with buttons stays up until it is clicked,
		// and this runs before the server starts. Answering writes the setting, and
		// its own listener rebuilds from there. `asking` is because one save can
		// arrive as create *and* change, which would stack identical prompts.
		asking = true;
		void askAboutBoard(folder.uri, decision.detected, label(decision.detected), label(decision.configured)).finally(
			() => {
				asking = false;
			}
		);
	}
	return false;
}

/**
 * Watch the file itself, so replugging a different board follows without a
 * reload. Virtual filesystems may never fire this, where a reload is the answer.
 */
export function watchBootOut(read: ReadStub, onChange: () => void): Disposable {
	const again = () =>
		void detectBoard(read)
			.then((changed) => changed && onChange())
			.catch((error) => logger.warn(`re-detecting the board failed: ${String(error)}`));

	// Rebound when the folder moves, the same way `AnalysisSession` rebuilds: the
	// root is where the file lives, so a watcher left on the old one reports a
	// drive nobody is looking at while the new drive announces nothing. No
	// re-detection on this first bind, which activation has just done.
	let watcher = watchFolder(again);
	const folders = workspace.onDidChangeWorkspaceFolders(() => {
		watcher?.dispose();
		watcher = watchFolder(again);
		// The new root is a different drive, so what it says goes, including
		// saying nothing, which drops a board adopted from the old one.
		again();
	});
	return new Disposable(() => {
		folders.dispose();
		watcher?.dispose();
	});
}

function watchFolder(again: () => void): Disposable | undefined {
	const folder = workspace.workspaceFolders?.[0];
	if (!folder) return undefined;
	const watcher = workspace.createFileSystemWatcher(new RelativePattern(folder, BOOT_OUT));
	return Disposable.from(watcher, watcher.onDidCreate(again), watcher.onDidChange(again), watcher.onDidDelete(again));
}

/**
 * The file's text, `undefined` when it is genuinely absent, and `null` when it
 * could not be read for any other reason. The difference matters: absence means
 * the drive went away and the board goes with it, while a board rewriting the
 * file at boot can fail a read for an instant and must not drop it.
 */
async function readBootOut(folder: Uri): Promise<string | undefined | null> {
	try {
		return new TextDecoder().decode(await workspace.fs.readFile(Uri.joinPath(folder, BOOT_OUT)));
	} catch (error) {
		// The normal case on every MicroPython board and every ordinary project.
		if (error instanceof FileSystemError && error.code === 'FileNotFound') return undefined;
		// Not absence, so the board stays adopted. At `warn` because everything
		// ordinary is the branch above: this is a drive that is there and unreadable.
		logger.warn(`could not read ${BOOT_OUT}, keeping the current board: ${String(error)}`);
		return null;
	}
}

/**
 * The one prompt, and the only path that writes anything.
 *
 * Two steps, because it is two questions: whether to switch, and how widely.
 * Four buttons in one row is what VS Code truncates to `Use it for t…`, and the
 * scope options need a sentence each that no button label can carry.
 */
async function askAboutBoard(
	folder: Uri,
	detectedId: string,
	detectedLabel: string,
	configuredLabel: string
): Promise<void> {
	const change = 'Change board…';
	const never = "Don't ask again";
	// Dismissing is the answer "keep what I have", which is VS Code's own
	// convention and one fewer button competing for the width.
	const choice = await window.showInformationMessage(
		`This folder looks like a ${boardPhrase(detectedLabel)}, ` +
			`but the selected board is ${boardPhrase(configuredLabel)}.`,
		change,
		never
	);

	if (stillHere(folder) === false) return;
	if (choice === never) return suppress(folder, detectedId);
	if (choice !== change) return;

	const scope = await pickScope(boardName(detectedLabel));
	// Both a dismissed picker and a folder that moved under it mean "not now".
	if (!scope || stillHere(folder) === false) return;

	try {
		await workspace.getConfiguration(SECTION).update(TARGET_KEY, detectedId, scope);
	} catch (error) {
		// A read-only drive, or a window with no folder to write settings into.
		// Suppressed for this board so a failure cannot become a loop.
		await suppress(folder, detectedId);
		void window.showErrorMessage(`Could not save the board: ${String(error)}`);
	}
}

/** Where to save it, with the consequence on the row it belongs to. */
async function pickScope(board: string): Promise<ConfigurationTarget | undefined> {
	const folderOnly = 'This folder only';
	const chosen = await window.showQuickPick(
		[
			// Kept short enough not to clip: this line is the whole reason the
			// warning moved off the notification and onto the option it applies to.
			{ label: folderOnly, detail: 'Adds .vscode/settings.json here, which restarts a running CircuitPython board.' },
			{ label: 'All projects', detail: 'Saves it in your user settings.' },
		],
		{ placeHolder: `Where should ${board} apply?` }
	);
	if (!chosen) return undefined;
	return chosen.label === folderOnly ? ConfigurationTarget.Workspace : ConfigurationTarget.Global;
}

/**
 * Whether the folder that raised the question is still the one open. A prompt
 * with buttons waits for a click, so it easily outlives a workspace change.
 */
function stillHere(folder: Uri): boolean {
	if (workspace.workspaceFolders?.[0]?.uri.toString() === folder.toString()) return true;
	logger.info('the workspace changed while the board question was open; leaving the new one alone');
	return false;
}

const suppressionKey = (folder: Uri, id: string) => `${folder.toString()} ${id}`;

function isSuppressed(folder: Uri, id: string): boolean {
	return (store?.get<string[]>(SUPPRESSED) ?? []).includes(suppressionKey(folder, id));
}

async function suppress(folder: Uri, id: string): Promise<void> {
	const key = suppressionKey(folder, id);
	const kept = store?.get<string[]>(SUPPRESSED) ?? [];
	if (!kept.includes(key)) await store?.update(SUPPRESSED, [...kept, key]);
}

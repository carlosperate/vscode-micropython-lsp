import { ExtensionContext, ProgressLocation, Uri, window, workspace } from 'vscode';

import { type Competing, initCompeting } from './competing-ui';
import { ENABLE_SECTION, isEnabled, PRODUCT, TARGET_SECTION } from './config';
import { detectBoard, effectiveTarget, initDetection, watchBootOut } from './detect';
import { shouldAnalyse, watchForBoardCode } from './dormant';
import { clientChannel, initLogging, logger } from './log';
import { AnalysisSession } from './session';
import { createCatalogueCache, type ReadStub, type Targets } from './target';
import { registerTargetApi } from './target-api';
import { createTargetUi } from './target-ui';
import { type EngineUrls } from './worker';

/** Where the generated stub catalogue and its layers live inside the extension. */
const STUBS = 'assets/stubs';

let session: AnalysisSession | undefined;
let engineUrls: EngineUrls;
let readStub: ReadStub;
/** One catalogue read, shared by the status bar, the commands and each session. */
let targets: Targets;
let competing: Competing | undefined;
/** Serialises the enable and target transitions, which can otherwise interleave. */
let queue: Promise<unknown> = Promise.resolve();

export async function activate(context: ExtensionContext) {
	initLogging(context);
	engineUrls = {
		host: Uri.joinPath(context.extensionUri, 'client/dist/engineWorkerMain.js').toString(true),
		engine: Uri.joinPath(context.extensionUri, 'assets/pyright.worker.js').toString(true),
	};
	readStub = stubReader(context);

	// Before the first start, which takes seconds: the picker and its status bar
	// item are what a user reaches for while waiting, and neither needs a session.
	// One catalogue read serves both, since the public commands need the same list.
	targets = createCatalogueCache(readStub);
	const targetUi = createTargetUi(targets);
	context.subscriptions.push(targetUi, registerTargetApi(targets));

	// Before the first start, not after: starting fetches the worker and waits for
	// the LSP handshake, and a setting changed during those seconds would
	// otherwise land on no listener and be lost.
	context.subscriptions.push(
		workspace.onDidChangeConfiguration((event) => {
			// Nothing awaits these, so a failure has to be reported here or it
			// becomes an unhandled rejection with nothing in the output channel.
			if (event.affectsConfiguration(ENABLE_SECTION)) {
				void enqueue(syncEnabled).catch((error) => logger.error(`could not apply ${ENABLE_SECTION}: ${String(error)}`));
			}
			if (event.affectsConfiguration(TARGET_SECTION)) {
				// Both: a board picked while dormant has no session for `applyTarget`
				// to rebuild, so `syncEnabled` is what starts one.
				void enqueue(syncEnabled).catch((error) => logger.error(`could not apply ${TARGET_SECTION}: ${String(error)}`));
				void enqueue(applyTarget).catch((error) => logger.error(`could not apply ${TARGET_SECTION}: ${String(error)}`));
			}
		})
	);

	// Before the first start, and awaited: a board found afterwards would boot a
	// worker on `auto` and immediately rebuild on the detected one. Never fatal,
	// since analysing on the standard library beats failing to activate.
	initDetection(context);
	await detectBoard(readStub).catch((error) => logger.warn(`board detection failed: ${String(error)}`));
	// The status bar was built before this ran, and no setting moved, so its own
	// listener never fires. Nothing to rebuild yet: the session starts below.
	targetUi.refresh();
	context.subscriptions.push(
		watchBootOut(readStub, () => {
			targetUi.refresh();
			// A board arriving is what makes this board work, so it also decides
			// whether we analyse and whether a competing engine is worth mentioning.
			competing?.refresh();
			void enqueue(syncEnabled).catch((error) => logger.error(`could not apply the detected board: ${String(error)}`));
			void enqueue(applyTarget).catch((error) => logger.error(`could not apply the detected board: ${String(error)}`));
		})
	);

	// Before the first start: it decides whether there is one, and its own first
	// look at the open files is what wakes an untouched `auto` in a board project.
	context.subscriptions.push(
		watchForBoardCode(() => {
			// Board code is also what gives the conflict prompt its standing.
			competing?.refresh();
			void enqueue(syncEnabled).catch((error) => logger.error(`could not start: ${String(error)}`));
		})
	);

	// The same path as a later toggle, and awaited, so a failure to start still
	// fails activation the way VS Code expects.
	await enqueue(syncEnabled);
	// `syncEnabled` returns silently when there is nothing to change, so without
	// this a dormant start says nothing at all in the one place a user is told to look.
	if (!session) logger.info(`${PRODUCT} is dormant: no board is chosen and nothing open imports one`);

	// After the start, and never awaited: it can raise a toast that waits for a
	// click, and nothing it asks about changes what we analyse.
	competing = initCompeting(context);
	context.subscriptions.push(competing);

	// Test seam, not a public API. Getters, because a restart replaces both.
	return {
		get client() {
			return session?.languageClient;
		},
		get pyright() {
			return session?.pyright;
		},
		// What the status bar is telling the user, asserted without a UI harness.
		get targetStatus() {
			return targetUi.status;
		},
		checkHealth: () => session?.checkHealth() ?? Promise.resolve(false),
	};
}

export async function deactivate(): Promise<void> {
	await enqueue(stopSession);
}

/**
 * Reads a bundled stub asset.
 *
 * `workspace.fs`, never `fetch`: on desktop the extension URI is `file:`, which
 * `fetch` cannot read. A `fetch` here passes every browser test and then fails
 * on desktop as "no board modules resolve", which reads like a missing
 * catalogue entry rather than a wrong API.
 */
function stubReader(context: ExtensionContext): ReadStub {
	return async (path) =>
		new TextDecoder().decode(await workspace.fs.readFile(Uri.joinPath(context.extensionUri, STUBS, path)));
}

/**
 * Converge on whatever the setting says now.
 *
 * The value is read here rather than captured at the event, so a queue holding
 * two toggles settles on the current setting rather than replaying a stale one.
 *
 * `session` is the record of whether we are running, not `languageClient`: a
 * restart leaves the client undefined for a moment, and keying on that would
 * build a second session over the top of one that is merely mid-restart.
 */
async function syncEnabled(): Promise<void> {
	const wanted = isEnabled() && shouldAnalyse();
	const running = session !== undefined;
	if (wanted === running) return;

	if (!wanted) {
		logger.info(isEnabled()
			? 'the board was cleared and nothing open imports one; stopping the language server'
			: `${ENABLE_SECTION} = false; stopping the language server`);
		await stopSession();
		return;
	}

	logger.info('starting the language server');
	await startSession();
}

/**
 * A new board is a new server, not a reconfigured one.
 *
 * The engine reads its seed once, at `initialize`, and merges it into a
 * filesystem it never removes from, so re-initialising the same worker would
 * leave the previous board's exclusive modules resolvable: switch an ESP32 for a
 * Pico and `esp32` and `espnow` quietly survive. The language client is no help
 * either, since it re-wraps the `Worker` it was constructed with. Replacing the
 * session is what builds a new worker and a new client.
 */
async function applyTarget(): Promise<void> {
	// Off: the next start reads the setting itself, so there is nothing to do.
	if (!session) return;

	// The event fires for any write to the key, including one that sets the value
	// it already had, and for a scope change that leaves the effective value
	// alone. Comparing against what the session actually loaded is also what stops
	// a save that changes `enable` and `target` together from booting a worker
	// twice: `syncEnabled` runs first and already starts on the new target.
	// The effective target, so a detected board counts as a change and a setting
	// that changes without moving it does not.
	const wanted = effectiveTarget();
	if (wanted === session.loadedTarget) {
		logger.trace(`${TARGET_SECTION} changed to the target already loaded (${wanted}); nothing to do`);
		return;
	}

	logger.info(`the target is now "${wanted}"; rebuilding the language server`);
	await window.withProgress(
		// The engine is already in the HTTP cache, so this is parse and analysis
		// rather than a re-download, but it is not instant either.
		{ location: ProgressLocation.Window, title: `${PRODUCT}: loading stubs` },
		async () => {
			await stopSession();
			await startSession();
		}
	);
}

async function startSession(): Promise<void> {
	// Off means off: the large basedpyright worker is only fetched here, so a
	// project that would rather use a different Python server pays nothing for
	// this one being installed.
	const starting = new AnalysisSession(engineUrls, clientChannel(), readStub, targets);
	session = starting;
	try {
		await starting.start();
	} catch (error) {
		// Or the next toggle sees a session that never started and does nothing.
		if (session === starting) session = undefined;
		throw error;
	}
}

async function stopSession(): Promise<void> {
	const stopping = session;
	// Cleared first: a stop takes a round trip, and until it returns the
	// extension must already look off to anything reading this.
	session = undefined;
	await stopping?.stop();
}

function enqueue<T>(task: () => Promise<T>): Promise<T> {
	const result = queue.then(task);
	// The chain must not carry a rejection forward, or one failed start blocks
	// every later toggle.
	queue = result.catch(() => {});
	return result;
}

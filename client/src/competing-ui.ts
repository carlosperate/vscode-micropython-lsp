import {
	commands,
	ConfigurationTarget,
	Disposable,
	ExtensionContext,
	Memento,
	Position,
	Range,
	StatusBarAlignment,
	type StatusBarItem,
	TextEditorRevealType,
	ThemeColor,
	Uri,
	window,
	workspace,
	WorkspaceEdit,
} from 'vscode';

import {
	describeConflict,
	detectEngines,
	type Engine,
	ENGINES,
	headingLine,
	planComment,
	README_SECTION,
	silenceFor,
	suppressionKey,
	watchedKeys,
} from './competing';
import { ENABLE_SECTION, isEnabled, PRODUCT, SECTION, settings, TARGET_KEY, TARGET_SECTION } from './config';
import { detectedBoard } from './detect';
import { boardCodeSeen, shouldAnalyse } from './dormant';
import { logger } from './log';

/**
 * Telling the user another Python engine is answering for the same file.
 *
 * VS Code merges every language server's results and offers no priority contest,
 * so this can only be a nudge. Nothing here disables an extension: we write the
 * competitor's own documented off switch, at workspace scope, and only on a click.
 */

/** Just under the board picker, which is the item this one is about. */
const STATUS_PRIORITY = 99;

/** Suppressed prompts, keyed by workspace *and* the set found. */
const SUPPRESSED = 'competing.dismissed';

/** Ours in the file, so a reworded comment is still recognised as ours. */
const MARKER = `Added by ${PRODUCT}`;

/** A loose file belongs to no project, and one answer covers every such window. */
const NO_FOLDER = '(no folder)';

/** Registered, never contributed: the status bar item is its only caller. */
const RESOLVE_COMMAND = `${SECTION}.resolveCompeting`;

let store: Memento | undefined;
let item: StatusBarItem | undefined;
/** What the status bar is currently standing for, and what a click acts on. */
let standing: { engines: readonly Engine[]; project: string | undefined; key: string } | undefined;
/** The set already announced this session, so the toast fires once per answer. */
let announced: string | undefined;
/** One menu at a time, so a second click does not stack QuickPicks. */
let asking = false;
/** One answer at a time, since the toast and the menu can both be open. */
let acting = false;

export interface Competing extends Disposable {
	/** Detection adopts a board without touching a setting, so it says so itself. */
	refresh(): void;
}

/**
 * Watch for a competitor, and say so until it is dealt with.
 *
 * The status bar carries it, not the notification: VS Code purges a buttoned
 * toast after twelve seconds unless its severity is Error, and the extension API
 * has no `sticky`, so a toast alone cannot be the thing a user comes back to.
 */
export function initCompeting(context: ExtensionContext): Competing {
	store = context.globalState;

	// Just below the board picker, which is the item this one explains.
	item = window.createStatusBarItem(StatusBarAlignment.Right, STATUS_PRIORITY);
	item.command = RESOLVE_COMMAND;
	item.name = `${PRODUCT} Conflict`;
	item.backgroundColor = new ThemeColor('statusBarItem.warningBackground');

	void evaluate(context);

	// Configuration, not `extensions.onDidChange`: detection reads settings, and
	// `extensions.all` cannot see the host a competitor lives in anyway.
	const disposable = Disposable.from(
		item,
		commands.registerCommand(RESOLVE_COMMAND, () => resolve(context)),
		workspace.onDidChangeConfiguration((event) => {
			// The target too: choosing a board is what gives us standing to say
			// another engine is wrong, and clearing it takes that standing away.
			if (event.affectsConfiguration(TARGET_SECTION) ||
				ENGINES.some((engine) => watchedKeys(engine).some((key) => event.affectsConfiguration(key)))) {
				void evaluate(context);
			}
			// `enable` decides both whether to speak at all and whether to draw it.
			if (event.affectsConfiguration(ENABLE_SECTION)) void evaluate(context);
		}),
		window.onDidChangeActiveTextEditor(() => render()),
		// A Python document is the one thing that can turn board code up; anything
		// else the workbench opens only changes whether the item is drawn.
		workspace.onDidOpenTextDocument((document) => {
			if (document.languageId === 'python') void evaluate(context);
			else render();
		})
	);

	return {
		refresh: () => void evaluate(context),
		dispose: () => {
			// Or a reactivation in the same host skips a toast for a conflict this
			// session has not shown.
			standing = announced = store = undefined;
			asking = acting = false;
			disposable.dispose();
		},
	};
}

/**
 * Whether this is board work at all, and the guard that matters.
 *
 * In ordinary Python the other engine is the correct one and we are not, so
 * telling that user to turn Pylance off would break their project. A board at
 * user scope is not enough on its own: that is what our picker writes, so it
 * follows the person rather than describing the project in front of them.
 */
function boardProject(): boolean {
	// Also the setting a user flips *because* they want the other one, and the
	// write would put it back.
	if (!isEnabled()) return false;
	// Dormant means no errors of ours to defend, and asking the same question twice
	// is how the two got to disagree.
	if (!shouldAnalyse()) return false;
	if (settings().inspect(TARGET_KEY)?.workspaceValue !== undefined) return true;
	if (detectedBoard()) return true;
	return boardCodeSeen();
}

/** The board picker's rule: a conflict about checking Python is moot while nobody looks at any. */
function render(): void {
	const wanted = standing && isEnabled() && window.activeTextEditor?.document.languageId === 'python';
	if (wanted) item?.show();
	else item?.hide();
}

async function evaluate(context: ExtensionContext): Promise<void> {
	const project = identity();
	const board = boardProject();
	const found = board ? detectEngines(configReader()) : [];
	// Which half said no, since "nothing found" and "not board work" look alike.
	logger.trace(`competing: boardProject=${board}, found=${found.map((e) => e.name).join(', ') || 'none'}`);
	const key = suppressionKey(project ?? NO_FOLDER, found);

	// Acting on it, by our button or by hand, is what takes this away again.
	if (!found.length || (store?.get<string[]>(SUPPRESSED) ?? []).includes(key)) {
		standing = undefined;
		render();
		return;
	}

	standing = { engines: found, project, key };
	const conflict = describeConflict(found);
	item!.text = `$(warning) ${conflict.status}`;
	item!.tooltip = `${conflict.title}. ${conflict.detail}\n\nClick to fix it.`;
	render();

	// Once per answer, and never awaited: the status bar is what stays if it is missed.
	if (announced === key) return;
	announced = key;
	logger.info(`another Python language server is analysing this project: ${found.map((e) => e.name).join(', ')}`);
	void announce(context);
}

/** The toast, which may well be missed. Losing it costs nothing. */
async function announce(context: ExtensionContext): Promise<void> {
	const current = standing;
	if (!current) return;
	const conflict = describeConflict(current.engines);
	const choice = await window.showWarningMessage(
		`${conflict.title}. ${conflict.detail}`,
		...(current.project ? [conflict.turnOff, 'Show me how'] : ['Show me how'])
	);
	if (choice === conflict.turnOff) await act(context, 'disable', current);
	else if (choice === 'Show me how') await act(context, 'readme', current);
}

/** The status bar item's own menu, which is where the full choice lives. */
async function resolve(context: ExtensionContext): Promise<void> {
	if (asking || !standing) return;
	const current = standing;
	const { engines, project } = current;
	const conflict = describeConflict(engines);

	const off = { label: conflict.turnOff, detail: conflict.turnOffDetail };
	const how = { label: 'Show me how to do it myself', detail: 'Opens the instructions in this extension\'s README.' };
	const keep = { label: conflict.keep, detail: conflict.keepDetail };

	asking = true;
	let picked;
	try {
		picked = await window.showQuickPick(project ? [off, how, keep] : [how, keep],
			{ title: conflict.title, placeHolder: conflict.detail, ignoreFocusOut: true });
	} finally {
		asking = false;
	}

	if (picked === off) await act(context, 'disable', current);
	else if (picked === how) await act(context, 'readme', current);
	else if (picked === keep) await act(context, 'keep', current);
}

/**
 * `asked` is what the prompt was showing, not what is current now: a prompt
 * outlives its question, so a second engine arriving while it is open would turn
 * a click on "stop Pylance" into a write for a set the user never saw.
 */
async function act(
	context: ExtensionContext,
	choice: 'disable' | 'readme' | 'keep',
	asked: NonNullable<typeof standing>
): Promise<void> {
	const current = standing;
	if (!current || current.key !== asked.key || identity() !== asked.project) {
		logger.info('the question changed while it was open; leaving the new answer alone');
		return;
	}
	// Both prompts can be open at once. Guarded here rather than around them: a
	// toast nobody clicks stays pending for the life of the session.
	if (acting) return;
	acting = true;
	try {
		await carryOut(context, choice, current);
	} finally {
		acting = false;
	}
}

async function carryOut(
	context: ExtensionContext,
	choice: 'disable' | 'readme' | 'keep',
	current: NonNullable<typeof standing>
): Promise<void> {
	if (choice === 'readme') return showReadme(context);
	if (choice === 'keep') return suppress(current.key, current.engines);
	// The write moves the settings detection reads, so the listener re-evaluates
	// and takes the item away.
	await applySilence(current.engines);
}

/**
 * The window, not the folder, and that differs from board detection on purpose:
 * a CIRCUITPY drive is per folder, while a competing engine analyses everything
 * open and the write lands at workspace scope, which covers the whole window.
 */
function identity(): string | undefined {
	const file = workspace.workspaceFile;
	// An untitled workspace has nowhere to save settings until it is saved.
	if (file && file.scheme !== 'untitled') return file.toString();
	return workspace.workspaceFolders?.[0]?.uri.toString();
}

const configReader = () => {
	const config = workspace.getConfiguration();
	return {
		// The schema default, not `has()`: that answers true for a value left behind
		// in someone's settings after the extension that owned it was uninstalled.
		contributes: (key: string) => config.inspect(key)?.defaultValue !== undefined,
		get: (key: string) => config.get(key),
	};
};

/**
 * Write the competitors' own off switches, then say so in the file.
 *
 * Values first and comment second, so failing to comment still leaves a correct
 * write. Exported because no harness can click the button that calls it.
 */
export async function applySilence(engines: readonly Engine[]): Promise<void> {
	const config = workspace.getConfiguration();
	// Added to their ignore entries rather than over them, so turning that engine
	// back on later still has theirs.
	const settings = silenceFor(engines, ENABLE_SECTION, (key) => config.get(key));
	try {
		for (const [key, value] of Object.entries(settings)) {
			await config.update(key, value, ConfigurationTarget.Workspace);
			logger.info(`wrote ${key} = ${JSON.stringify(value)} to the workspace settings`);
		}
	} catch (error) {
		logger.error(`could not write the workspace settings: ${String(error)}`);
		void window.showErrorMessage(`${PRODUCT} could not write this project's settings. The output channel has the detail.`);
		return;
	}

	await annotate(Object.keys(settings)).catch((error: unknown) => {
		// The values are what matter and they are already in. Not worth a popup.
		logger.warn(`the settings were written but could not be commented: ${String(error)}`);
	});
}

/**
 * Say who wrote these, since the file is one the project commits.
 *
 * A separate edit because `update()` cannot carry a comment, and rewriting the
 * file ourselves would lose the formatting and comments it preserves.
 */
async function annotate(keys: readonly string[]): Promise<void> {
	const target = settingsFile();
	if (!target) return;

	const document = await workspace.openTextDocument(target);
	const comment = planComment(document.getText(), keys, MARKER, [
		`${MARKER}: this project is analysed`,
		"against one board's modules, so other Python language servers are off here.",
	]);
	if (!comment) return;

	const edit = new WorkspaceEdit();
	edit.insert(target, new Position(comment.line, 0), comment.text);
	if (!(await workspace.applyEdit(edit))) throw new Error('the edit was refused');
	await document.save();
}

/** Where workspace scope actually lands: a `.code-workspace` when there is one. */
function settingsFile(): Uri | undefined {
	const file = workspace.workspaceFile;
	if (file && file.scheme !== 'untitled') return file;
	const folder = workspace.workspaceFolders?.[0]?.uri;
	return folder && Uri.joinPath(folder, '.vscode', 'settings.json');
}

/**
 * The bundled copy, scrolled to the section that explains it.
 *
 * The source rather than the rendered preview: `markdown.showPreview` takes no
 * anchor, and the only command that does is private.
 */
async function showReadme(context: ExtensionContext): Promise<void> {
	try {
		const document = await workspace.openTextDocument(Uri.joinPath(context.extensionUri, 'README.md'));
		const line = headingLine(document.getText(), README_SECTION) ?? 0;
		const at = new Range(line, 0, line, 0);
		const editor = await window.showTextDocument(document, { preview: false, selection: at });
		editor.revealRange(at, TextEditorRevealType.AtTop);
	} catch (error) {
		logger.warn(`could not open the README: ${String(error)}`);
	}
}

async function suppress(key: string, engines: readonly Engine[]): Promise<void> {
	const kept = store?.get<string[]>(SUPPRESSED) ?? [];
	if (!kept.includes(key)) await store?.update(SUPPRESSED, [...kept, key]);
	logger.info(`leaving ${engines.map((e) => e.name).join(', ')} alone in this workspace; not asking again for this set`);
	standing = undefined;
	item?.hide();
}

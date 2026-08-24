/**
 * The seam another extension calls: one that knows which board is plugged in
 * asks for it here rather than writing our setting itself. Neither command is in
 * `contributes.commands`, which would list it in the Keyboard Shortcuts editor;
 * each has an explicit `onCommand:` activation event instead, and those are the
 * only reason calling one from cold wakes us. Do not remove them.
 */

import { commands, ConfigurationTarget, Disposable } from 'vscode';

import { readTarget, SECTION, settings, TARGET_KEY } from './config';
import { detectedBoard, effectiveTarget } from './detect';
import { logger } from './log';
import { type Target, type Targets } from './target';
import { chooseWriteScope } from './target-pick';

/** Contributed in `package.json`, and hidden from the palette there: both take or answer data. */
export const SET_TARGET_COMMAND = `${SECTION}.setTarget`;
export const GET_TARGET_COMMAND = `${SECTION}.getTarget`;

/** What `getTarget` answers: what is true now, never a promise of what stays true. */
export interface TargetInfo {
	/** The board being analysed: the setting, or a detected one while it reads `auto`. */
	readonly id: string;
	/** The setting as written, which is `auto` until somebody chooses. */
	readonly configured: string;
	/** What `boot_out.txt` announced, whether or not it is the one in force. */
	readonly detected?: string;
	/** The catalogue label for `id`, absent for an id this version does not ship. */
	readonly label?: string;
}

export function registerTargetApi(targets: Targets): Disposable {
	return Disposable.from(
		commands.registerCommand(SET_TARGET_COMMAND, (id: unknown) => setTarget(targets, id)),
		commands.registerCommand(GET_TARGET_COMMAND, () => getTarget(targets))
	);
}

/**
 * Apply a board by id, answering whether it is now the one in force.
 *
 * `false` rather than a throw for an id we do not ship: a caller matching its own
 * hardware against a catalogue it cannot see should not need a `try` for the
 * ordinary answer, and the reason is in the output channel either way.
 */
async function setTarget(targets: Targets, id: unknown): Promise<boolean> {
	if (typeof id !== 'string' || !id) {
		logger.warn(`${SET_TARGET_COMMAND} takes a board id, and was called with ${JSON.stringify(id) ?? 'nothing'}`);
		return false;
	}

	const list = await boardList(targets, SET_TARGET_COMMAND);
	if (!list) return false;
	if (!list.some((target) => target.id === id)) {
		logger.warn(`${SET_TARGET_COMMAND}: "${id}" is not a board this version ships, so nothing was changed`);
		return false;
	}

	// The picker's rule: an unchanged pick is not a write. Against the setting and
	// not the board in force, so a caller naming the board detection already
	// adopted still pins it, which is what asking for it means.
	if (readTarget() === id) {
		logger.info(`${SET_TARGET_COMMAND}: "${id}" is already the chosen board, so nothing was written`);
		return true;
	}

	try {
		await applyTarget(id, SET_TARGET_COMMAND);
	} catch (error) {
		logger.error(`${SET_TARGET_COMMAND} could not save "${id}": ${String(error)}`);
		return false;
	}
	return true;
}

/**
 * What is being analysed, and why. `configured` and `detected` are separate
 * because a caller has to be able to tell a board somebody chose from one a drive
 * announced, or it overwrites a deliberate choice to say what it already knows.
 */
async function getTarget(targets: Targets): Promise<TargetInfo> {
	const id = effectiveTarget();
	const list = await boardList(targets, GET_TARGET_COMMAND);
	return { id, configured: readTarget(), detected: detectedBoard(), label: list?.find((t) => t.id === id)?.label };
}

/** The list, or nothing: a broken asset is the caller's answer, not its exception. */
async function boardList(targets: Targets, command: string): Promise<readonly Target[] | undefined> {
	try {
		return await targets();
	} catch (error) {
		logger.error(`${command} could not read the board list: ${String(error)}`);
		return undefined;
	}
}

/**
 * Write the setting, which is the single source of truth everything else reads.
 * Throws rather than reporting, because the picker has a user in front of it and
 * the command has a caller: they report a failed write differently.
 */
export async function applyTarget(id: string, source: string): Promise<void> {
	const config = settings();
	const scope = chooseWriteScope(config.inspect<string>(TARGET_KEY));
	logger.info(`${source}: writing ${SECTION}.${TARGET_KEY} = "${id}" (${scope})`);
	const target = scope === 'workspace' ? ConfigurationTarget.Workspace : ConfigurationTarget.Global;
	await config.update(TARGET_KEY, id, target);
}

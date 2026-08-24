import { Disposable, type TextDocument, window, workspace } from 'vscode';

import { importsBoardModule } from './board-code';
import { effectiveTarget } from './detect';
import { logger } from './log';
import { AUTO_TARGET } from './target';

/**
 * Whether to analyse this project at all.
 *
 * `auto` means decide automatically, and for ordinary Python the answer is no:
 * seeding a board's modules there reports `subprocess` and every installed
 * package as missing, while the general-purpose engine beside us is the correct
 * one. Picking a board, or plugging one in, is what says otherwise.
 */

/** Sticky, or analysis would stop on opening a file that imports nothing. */
let sawBoardCode = false;

export const shouldAnalyse = (): boolean => effectiveTarget() !== AUTO_TARGET || sawBoardCode;

/** The same answer the conflict prompt needs, so the two cannot disagree. */
export const boardCodeSeen = (): boolean => sawBoardCode;

/**
 * Watch the open files for board code, and say when the answer moves.
 *
 * Only documents the editor already holds: the project we must not walk is the
 * large non-board one this exists to stay out of.
 */
export function watchForBoardCode(changed: () => void): Disposable {
	const look = (document?: TextDocument): void => {
		if (sawBoardCode || document?.languageId !== 'python') return;
		if (!importsBoardModule(document.getText())) return;
		sawBoardCode = true;
		logger.info('this project imports board modules; starting the language server');
		changed();
	};

	// Active first: it activated us, so one scan usually settles it.
	const lookEverywhere = (): void => {
		look(window.activeTextEditor?.document);
		for (const open of workspace.textDocuments) look(open);
	};
	lookEverywhere();

	return Disposable.from(
		// Or a reactivation in the same host inherits the last one's answer.
		new Disposable(() => (sawBoardCode = false)),
		window.onDidChangeActiveTextEditor((editor) => look(editor?.document)),
		workspace.onDidOpenTextDocument(look),
		// Saving, never typing: a keystroke listener is a worse trade than the wait.
		workspace.onDidSaveTextDocument(look),
		// A folder leaving can take the board work with it.
		workspace.onDidChangeWorkspaceFolders(() => {
			sawBoardCode = false;
			lookEverywhere();
			changed();
		})
	);
}

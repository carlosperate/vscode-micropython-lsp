import { ExtensionContext, Memento, window } from 'vscode';

/**
 * Notices shown once per project and then never again.
 *
 * A restart, a target switch and a reload all rebuild the session, so anything
 * said from there would be said again every time without this. `workspaceState`
 * rather than `globalState` because what there is to say is about the files in
 * front of the user: spending it globally silences the next project too.
 */

let store: Memento | undefined;

/** Once, from `activate`, before anything can have something to say. */
export function initNotices(context: ExtensionContext): void {
	store = context.workspaceState;
}

export async function showOnce(key: string, message: string): Promise<void> {
	const id = `notice.${key}`;
	if (!store || store.get<boolean>(id)) return;
	// Recorded before it is shown, so one left un-dismissed is still spent.
	await store.update(id, true);
	void window.showInformationMessage(message);
}

import { ExtensionContext, Memento, window } from 'vscode';

/**
 * Notices shown once and then never again, remembered across sessions.
 *
 * A restart, a target switch and a reload all rebuild the session, so anything
 * said from there would be said again every time without this.
 */

let store: Memento | undefined;

/** Once, from `activate`, before anything can have something to say. */
export function initNotices(context: ExtensionContext): void {
	store = context.globalState;
}

export async function showOnce(key: string, message: string): Promise<void> {
	const id = `notice.${key}`;
	if (!store || store.get<boolean>(id)) return;
	// Recorded before it is shown, so one left un-dismissed is still spent.
	await store.update(id, true);
	void window.showInformationMessage(message);
}

/**
 * Which other Python language servers are analysing this project.
 *
 * Detection is by contributed setting, never by extension id: `extensions.all`
 * answers for the current host only, and every competing engine is `main`-only
 * while we are in the worker host. Measured on desktop, where it listed us alone
 * with four Python extensions installed beside us.
 */

/** One competing engine: how to notice it, and how to ask it to stand down. */
export interface Engine {
	/** What a notification calls it. */
	readonly name: string;
	/** A key only it contributes, so its schema being present is the extension being installed. */
	readonly probe: string;
	/** Written at workspace scope to turn its language services off. */
	readonly silence: Readonly<Record<string, unknown>>;
	/** A sharper name, used only when this key is contributed as well. */
	readonly preciseName?: { readonly key: string; readonly name: string };
}

/**
 * The one list. `README.md`'s settings block is generated from nothing, so a test
 * parses it and compares, because two hand-kept copies drift.
 */
export const ENGINES: readonly Engine[] = [
	{
		// This key is the Python extension's and its checker may be Jedi, so the
		// generic name is the safe one. Possessive, because it starts a sentence in
		// the title and sits mid-sentence in the button.
		name: "Microsoft's Python extension",
		probe: 'python.languageServer',
		silence: { 'python.languageServer': 'None' },
		// `python.analysis.*` is Pylance's alone, so it is what proves the name.
		preciseName: { key: 'python.analysis.ignore', name: 'Pylance' },
	},
	{
		name: 'Pyright',
		// `disableLanguageServices` stops hover and completion but not diagnostics,
		// so the ignore list is the half that clears the squiggles.
		probe: 'pyright.disableLanguageServices',
		silence: { 'pyright.disableLanguageServices': true, 'python.analysis.ignore': ['**'] },
	},
	{
		name: 'basedpyright',
		probe: 'basedpyright.disableLanguageServices',
		silence: { 'basedpyright.disableLanguageServices': true, 'basedpyright.analysis.ignore': ['**'] },
	},
	{
		name: 'ty',
		probe: 'ty.disableLanguageServices',
		silence: { 'ty.disableLanguageServices': true },
	},
	{
		name: 'Pyrefly',
		probe: 'python.pyrefly.disableLanguageServices',
		silence: { 'python.pyrefly.disableLanguageServices': true, 'python.pyrefly.disableTypeErrors': true },
	},
];

/** The two reads detection needs, which `WorkspaceConfiguration` already answers. */
export interface ConfigReader {
	/**
	 * Not "the key has a value": uninstalling leaves settings behind, and a stale
	 * `python.languageServer` would name an extension that is long gone. Only a
	 * live contributor supplies a schema default.
	 */
	contributes(key: string): boolean;
	get(key: string): unknown;
}

/** Already standing down: every setting we would write is the value we would write. */
function isQuiet(config: ConfigReader, engine: Engine): boolean {
	return Object.entries(engine.silence)
		.every(([key, value]) => JSON.stringify(config.get(key)) === JSON.stringify(value));
}

/**
 * Installed **and** still checking.
 *
 * The second half is what makes this self-silencing: taking the advice, by our
 * button or by hand, stops matching, so no flag records that we asked. Measured
 * against every off switch an engine has, since Pyright keeps reporting errors
 * with `disableLanguageServices` alone.
 */
export function detectEngines(config: ConfigReader, engines: readonly Engine[] = ENGINES): readonly Engine[] {
	return engines
		.filter((engine) => config.contributes(engine.probe) && !isQuiet(config, engine))
		.map((engine) => {
			const precise = engine.preciseName;
			return precise && config.contributes(precise.key) ? { ...engine, name: precise.name } : engine;
		});
}

/**
 * Everything the button writes: the detected engines' own keys, and our `enable`
 * so the file says what it is doing rather than only what it is switching off.
 *
 * `enableKey` is passed rather than imported because `config.ts` reaches `vscode`
 * and this module is unit-tested in Node.
 */
export function silenceFor(
	engines: readonly Engine[],
	enableKey: string,
	existing: (key: string) => unknown = () => undefined
): Record<string, unknown> {
	const settings: Record<string, unknown> = { [enableKey]: true };
	for (const engine of engines) {
		for (const [key, value] of Object.entries(engine.silence)) settings[key] = merge(existing(key), value);
	}
	return settings;
}

/**
 * Add to a list rather than replacing it.
 *
 * The ignore lists are the only settings here a user may already have filled in.
 * `["**"]` covers everything anyway, so appending keeps their entries for
 * whenever they turn that engine back on.
 */
function merge(existing: unknown, wanted: unknown): unknown {
	if (!Array.isArray(wanted) || !Array.isArray(existing)) return wanted;
	return [...existing, ...wanted.filter((entry) => !existing.includes(entry))];
}

/**
 * What `Keep both` remembers: this workspace, and exactly this set.
 *
 * Sorted, so a different order is the same answer. A set that gains an engine
 * asks again; one that loses an engine and gets it back does not, deliberately,
 * since that question was already answered.
 */
export function suppressionKey(workspace: string, engines: readonly Engine[]): string {
	return `${workspace}::${engines.map((engine) => engine.name).sort().join(',')}`;
}

/**
 * Names no desktop Python program imports, so seeing one is board code.
 *
 * Deliberately short and exclusive. `time` and `os` exist on a board and on a
 * laptop, so they say nothing; these say the file is for hardware.
 */
const BOARD_IMPORTS = [
	'machine', 'microbit', 'board', 'digitalio', 'analogio', 'busio', 'pulseio',
	'neopixel', 'micropython', 'circuitpython', 'ulab', 'pyb',
];

/** Whether a file's imports mark it as written for a board. */
export function importsBoardModule(source: string): boolean {
	return BOARD_IMPORTS.some((name) =>
		new RegExp(`^[^\\S\\n]*(?:import\\s+${name}\\b|from\\s+${name}[\\s.])`, 'm').test(source));
}

/** The README section `Show me how` opens. A test pins it against the file. */
export const README_SECTION = 'Using it alongside other Python extensions';

/**
 * The line a heading is on, for scrolling a file to it. Matched whole, so a
 * renamed section is a miss rather than a near miss landing somewhere else.
 */
export function headingLine(markdown: string, heading: string): number | undefined {
	const wanted = heading.trim().toLowerCase();
	const at = markdown.split('\n').findIndex(
		(line) => /^#{1,6}\s/.test(line) && line.replace(/^#{1,6}\s+/, '').trim().toLowerCase() === wanted
	);
	return at === -1 ? undefined : at;
}

/** Where a comment goes in a settings file, and the text to insert there. */
export interface Comment {
	/** Zero-based, and the comment goes above it. */
	readonly line: number;
	readonly text: string;
}

/**
 * Place the comment above the first key written, matching its indentation.
 *
 * Nothing when the marker is there, so clicking twice does not stack copies, and
 * nothing when no key was found, so it never stands over settings that are not.
 */
export function planComment(
	document: string,
	keys: readonly string[],
	marker: string,
	body: readonly string[]
): Comment | undefined {
	if (document.includes(marker)) return undefined;

	// A property line, not the text anywhere: the key also appears in comments and
	// string values, and the comment would land above one of those instead.
	const found = keys
		.map((key) => new RegExp(`^([^\\S\\n]*)"${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^\\S\\n]*:`, 'm').exec(document))
		.filter((match): match is RegExpExecArray => match !== null);
	if (!found.length) return undefined;

	// The match starts at the line, so its first group is that line's indentation.
	const first = found.reduce((earliest, match) => (earliest.index <= match.index ? earliest : match));
	const line = document.slice(0, first.index).split('\n').length - 1;
	return { line, text: body.map((text) => `${first[1]}// ${text}\n`).join('') };
}

/**
 * Everything the user reads about the conflict.
 *
 * Written for someone who does not know what a language server is and may not
 * know Pylance is installed, so it leads with the symptom rather than the cause.
 */
export interface Conflict {
	readonly status: string;
	readonly title: string;
	readonly detail: string;
	readonly turnOff: string;
	readonly turnOffDetail: string;
	readonly keep: string;
	readonly keepDetail: string;
}

/** Names them while there are few enough to be worth naming. */
function nameList(engines: readonly Engine[]): string {
	const names = engines.map((engine) => engine.name);
	if (names.length === 1) return names[0];
	if (names.length === 2) return `${names[0]} and ${names[1]}`;
	return `${names.length} other Python extensions`;
}

/**
 * Kept short: `detail` is the QuickPick's placeholder and `turnOffDetail` a row
 * under a label, and both were truncated at an ordinary window width. Naming the
 * engine once in the title, then a pronoun, is what buys the room.
 */
export function describeConflict(engines: readonly Engine[]): Conflict {
	const who = nameList(engines);
	const many = engines.length > 1;
	return {
		// The same text however many were found, so the item stays recognisable.
		status: 'Incorrect Python errors',
		title: many ? 'Other Python extensions are also checking this code' : `${who} is also checking this code`,
		detail: many
			? 'They do not know about MicroPython/CircuitPython, so their errors are added to ours.'
			: 'It does not know about MicroPython/CircuitPython, so its errors are added to ours.',
		// Not "turn it off": one setting changes, and that extension's debugging and
		// test running carry on working.
		turnOff: `Stop ${who} checking this project`,
		turnOffDetail: 'Affects this project only, and only that extension\'s checking.',
		keep: 'Leave things as they are',
		keepDetail: `Keeps ${many ? 'them all' : 'both'} checking this code, and stops showing this.`,
	};
}

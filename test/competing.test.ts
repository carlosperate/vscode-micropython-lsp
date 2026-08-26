import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
	type ConfigReader,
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
} from '../client/src/competing';

const ENABLE_KEY = 'micropython-lsp.enable';

/** A workbench where `contributed` is what somebody registered, values and all. */
function reader(contributed: Record<string, unknown>): ConfigReader {
	return {
		contributes: (key: string) => key in contributed,
		get: (key: string) => contributed[key],
	};
}

/** A key with a value but no live owner, which is what an uninstall leaves behind. */
const stale = (values: Record<string, unknown>): ConfigReader => ({
	contributes: () => false,
	get: (key: string) => values[key],
});

const engine = (name: string): Engine => {
	const found = ENGINES.find((e) => e.name === name || e.preciseName?.name === name);
	if (!found) throw new Error(`no engine named ${name}`);
	return found;
};

/** As `describeConflict` receives it: the sharper name already resolved. */
const named = (name: string): Engine => ({ ...engine(name), name });

describe('detectEngines', () => {
	it('says nothing when nobody else is installed', () => {
		expect(detectEngines(reader({}))).toEqual([]);
	});

	it('finds an engine that is installed and still analysing', () => {
		const found = detectEngines(reader({ 'python.languageServer': 'Default' }));
		expect(found.map((e) => e.name)).toEqual(["Microsoft's Python extension"]);
	});

	// `python.languageServer` belongs to the Python extension and also selects
	// Jedi, so calling it Pylance is only right when Pylance is actually there.
	it('names Pylance only when Pylance itself is installed', () => {
		const withPylance = detectEngines(reader({
			'python.languageServer': 'Default',
			'python.analysis.ignore': [],
		}));
		expect(withPylance.map((e) => e.name)).toEqual(['Pylance']);

		const jediOnly = detectEngines(reader({ 'python.languageServer': 'Jedi' }));
		expect(jediOnly.map((e) => e.name)).toEqual(["Microsoft's Python extension"]);
	});

	// The whole reason there is no "we already warned" flag: taking the advice,
	// by our button or by hand, is what stops the question being asked again.
	it('ignores one that has already stood down', () => {
		expect(detectEngines(reader({ 'python.languageServer': 'None' }))).toEqual([]);
		expect(detectEngines(reader({
			'basedpyright.disableLanguageServices': true,
			'basedpyright.analysis.ignore': ['**'],
		}))).toEqual([]);
	});

	// Half-silenced is not silenced: Pyright keeps reporting errors with
	// `disableLanguageServices` alone, so it is still worth mentioning.
	it('still reports one whose other off switch is unset', () => {
		const found = detectEngines(reader({ 'pyright.disableLanguageServices': true }));
		expect(found.map((e) => e.name)).toEqual(['Pyright']);
	});

	// Uninstalling an extension leaves its settings behind, and a leftover value
	// must not conjure a warning naming an extension that is gone.
	it('ignores a setting whose extension is no longer installed', () => {
		expect(detectEngines(stale({ 'python.languageServer': 'Jedi' }))).toEqual([]);
	});

	// The invariant the whole design rests on: what the button writes must be what
	// detection reads as quiet. It was not, for anyone with an ignore list already,
	// because the write appends to one and this demanded an exact match.
	it('is silenced by exactly what the button writes, existing entries and all', () => {
		for (const before of [
			{ 'pyright.disableLanguageServices': false },
			{ 'pyright.disableLanguageServices': false, 'python.analysis.ignore': ['generated/**'] },
			{ 'python.languageServer': 'Default', 'python.analysis.ignore': [] },
			{ 'basedpyright.disableLanguageServices': false, 'basedpyright.analysis.ignore': ['vendor/**'] },
		]) {
			const found = detectEngines(reader(before));
			expect(found.length).toBeGreaterThan(0);
			const written = silenceFor(found, ENABLE_KEY, (key) => (before as Record<string, unknown>)[key]);
			expect(detectEngines(reader({ ...before, ...written }))).toEqual([]);
		}
	});

	it('reports only the ones installed, out of several', () => {
		const found = detectEngines(reader({
			'python.languageServer': 'Pylance',
			'python.analysis.ignore': [],
			'basedpyright.disableLanguageServices': false,
		}));
		expect(found.map((e) => e.name)).toEqual(['Pylance', 'basedpyright']);
	});

	// Measured in a real workbench: basedpyright contributes
	// `configurationDefaults: { "python.languageServer": "None" }`, so installing it
	// switches Pylance off. Reading the effective value is what sees that.
	it('follows a default one competitor sets on another', () => {
		const found = detectEngines(reader({
			'python.languageServer': 'None',
			'basedpyright.disableLanguageServices': false,
		}));
		expect(found.map((e) => e.name)).toEqual(['basedpyright']);
	});
});

describe('silenceFor', () => {
	it('writes our own enable, and only the detected engines keys', () => {
		const settings = silenceFor([engine('Pyright')], ENABLE_KEY);
		expect(settings).toEqual({
			[ENABLE_KEY]: true,
			'pyright.disableLanguageServices': true,
			'python.analysis.ignore': ['**'],
		});
	});

	// The ignore lists are the only keys a user may already have filled in, and
	// replacing one loses entries they would want back if they re-enable it.
	it('adds to an existing ignore list instead of replacing it', () => {
		const existing = (key: string) => (key === 'python.analysis.ignore' ? ['generated/**'] : undefined);
		const settings = silenceFor([engine('Pyright')], ENABLE_KEY, existing);
		expect(settings['python.analysis.ignore']).toEqual(['generated/**', '**']);
	});

	it('does not add the same entry twice', () => {
		const existing = (key: string) => (key === 'python.analysis.ignore' ? ['**'] : undefined);
		const settings = silenceFor([engine('Pyright')], ENABLE_KEY, existing);
		expect(settings['python.analysis.ignore']).toEqual(['**']);
	});

	it('names nothing belonging to an engine that is not installed', () => {
		const written = Object.keys(silenceFor([engine('ty')], ENABLE_KEY));
		expect(written).not.toContain('python.languageServer');
		expect(written).not.toContain('basedpyright.disableLanguageServices');
	});
});

describe('suppressionKey', () => {
	it('is the same answer whatever order the engines arrive in', () => {
		const one = suppressionKey('file:///w', [engine('Pylance'), engine('ty')]);
		const other = suppressionKey('file:///w', [engine('ty'), engine('Pylance')]);
		expect(one).toBe(other);
	});

	it('changes when the set gains an engine, and when the workspace does', () => {
		const base = suppressionKey('file:///w', [engine('Pylance')]);
		expect(suppressionKey('file:///w', [engine('Pylance'), engine('ty')])).not.toBe(base);
		expect(suppressionKey('file:///other', [engine('Pylance')])).not.toBe(base);
	});
});

describe('describeConflict', () => {
	// Written for someone who does not know what a language server is: the words
	// that must not creep back in are the ones this asserts against.
	it('avoids jargon a learner would not have', () => {
		const conflict = describeConflict([engine('Pylance')]);
		const everything = Object.values(conflict).join(' ').toLowerCase();
		// Not "IntelliSense": that is in our own name, which is not jargon we chose
		// to explain a concept with.
		for (const jargon of ['language server', 'lsp', 'analysing', 'module', 'stub', 'diagnostic', 'typeshed']) {
			expect(everything).not.toContain(jargon);
		}
	});

	// "Stop it checking", never "turn it off": one setting changes, and that
	// extension's debugging and test running carry on working.
	it('names one engine, and offers to stop it checking rather than to disable it', () => {
		const conflict = describeConflict([named('Pylance')]);
		expect(conflict.title).toBe('Pylance is also checking this code');
		expect(conflict.turnOff).toBe('Stop Pylance checking this project');
		expect(conflict.turnOffDetail).toContain('this project only');
	});

	it('names two engines rather than counting them', () => {
		const conflict = describeConflict([named('Pylance'), engine('ty')]);
		expect(conflict.turnOff).toBe('Stop Pylance and ty checking this project');
		expect(conflict.title).toBe('Other Python extensions are also checking this code');
	});

	// The name is said once, in the title, and the detail refers back to it. Both
	// halves are truncated in a QuickPick if they repeat it.
	it('names the engine in the title and uses a pronoun in the detail', () => {
		expect(describeConflict([named('Pylance')]).detail).toMatch(/^It does not know/);
		expect(describeConflict([named('Pylance'), engine('ty')]).detail).toMatch(/^They do not know/);
	});

	// Measured against a real QuickPick, where both of these lost their ends.
	it('keeps the two truncated strings short', () => {
		for (const engines of [[named('Pylance')], [named('Pylance'), engine('ty')]]) {
			const conflict = describeConflict(engines);
			expect(conflict.detail.length).toBeLessThanOrEqual(90);
			expect(conflict.turnOffDetail.length).toBeLessThanOrEqual(90);
		}
	});

	// Five names would not fit a status bar tooltip or a button.
	it('counts them once there are too many to name', () => {
		const many = [named('Pylance'), engine('ty'), engine('Pyright')];
		expect(describeConflict(many).turnOff).toBe('Stop 3 other Python extensions checking this project');
	});

	// The same text however many were found: an item that rewords itself as
	// extensions come and go is harder to recognise.
	it('describes the symptom in the status bar, and says the same for any number', () => {
		const one = describeConflict([engine('Pylance')]).status;
		const many = describeConflict([engine('Pylance'), engine('ty')]).status;
		expect(one).toBe('Incorrect Python errors');
		expect(many).toBe(one);
	});
});

describe('headingLine', () => {
	it('finds the heading whatever its level', () => {
		expect(headingLine('intro\n\n## A Section\n\nbody\n', 'a section')).toBe(2);
	});

	it('does not match a heading that merely starts the same way', () => {
		expect(headingLine('## A Section And More\n', 'A Section')).toBeUndefined();
	});

	it('ignores a line that only looks like a heading', () => {
		expect(headingLine('#hashtag A Section\n', 'A Section')).toBeUndefined();
	});
});

describe('planComment', () => {
	const body = ['Added by Product: first line.', 'second line.'];
	const file = '{\n\t"micropython-lsp.enable": true,\n\t"python.languageServer": "None"\n}\n';

	it('goes above the first key written, with that key\'s indentation', () => {
		const comment = planComment(file, ['python.languageServer', 'micropython-lsp.enable'], 'Added by Product', body);
		expect(comment).toEqual({ line: 1, text: '\t// Added by Product: first line.\n\t// second line.\n' });
	});

	// Clicking the button twice, or a second engine arriving later, must not
	// stack a second copy of the same comment.
	it('does nothing when the marker is already in the file', () => {
		const already = file.replace('{\n', '{\n\t// Added by Product: first line.\n');
		expect(planComment(already, ['python.languageServer'], 'Added by Product', body)).toBeUndefined();
	});

	// Or the comment stands over settings that are not there, which is worse than
	// no comment at all.
	it('does nothing when none of the keys is in the file', () => {
		expect(planComment(file, ['ty.disableLanguageServices'], 'Added by Product', body)).toBeUndefined();
	});

	// The key can appear in a comment or as somebody's string value, and the
	// comment would then be inserted above that line instead of the setting.
	it('anchors to a real property, not to the key appearing in prose', () => {
		const tricky = '{\n\t// note: "python.languageServer" was discussed here\n\t"other.setting": "python.languageServer",\n' +
			'\t"python.languageServer": "None"\n}\n';
		expect(planComment(tricky, ['python.languageServer'], 'Added by Product', body)?.line).toBe(3);
	});

	it('handles a file whose keys are not indented', () => {
		const flat = '{\n"python.languageServer": "None"\n}\n';
		expect(planComment(flat, ['python.languageServer'], 'Added by Product', body)?.text)
			.toBe('// Added by Product: first line.\n// second line.\n');
	});
});

/**
 * The README tells users to write these by hand, so the two lists have to agree:
 * a key fixed in one place and not the other is advice that no longer matches
 * what the button does.
 */
describe('the README settings block', () => {
	const readme = readFileSync(fileURLToPath(new URL('../README.md', import.meta.url)), 'utf8');

	/** The one ```jsonc block, minus its comments, which are the grouping. */
	function documented(markdown = readme): Record<string, unknown> {
		const block = /```jsonc\r?\n([\s\S]*?)```/.exec(markdown);
		if (!block) throw new Error('README.md has no jsonc settings block');
		return JSON.parse(block[1].replace(/^\s*\/\/.*$/gm, '')) as Record<string, unknown>;
	}

	// `Show me how` scrolls to this heading, and lands the reader at the top of the
	// file instead if it is ever renamed.
	it('still has the section that button scrolls to', () => {
		expect(headingLine(readme, README_SECTION)).toBeDefined();
	});

	it('documents exactly what the button writes with either line ending', () => {
		const everything = silenceFor(ENGINES, ENABLE_KEY);
		// `enable` is ours and the README explains it in its own section, so the
		// block a user copies is the competitors' keys alone.
		delete everything[ENABLE_KEY];
		for (const newline of ['\n', '\r\n']) {
			expect(documented(readme.replace(/\r?\n/g, newline))).toEqual(everything);
		}
	});
});

describe('watchedKeys', () => {
	// Watching the probe alone left the warning up until a reload.
	it('covers every key that can silence an engine', () => {
		for (const engine of ENGINES) {
			expect(watchedKeys(engine)).toContain(engine.probe);
			for (const key of Object.keys(engine.silence)) expect(watchedKeys(engine)).toContain(key);
		}
	});
});

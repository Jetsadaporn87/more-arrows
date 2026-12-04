import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { loadTsModule } from "./helpers/loadTsModule.mjs";

const {
	scanDocumentArrowTokens,
	findArrowIdAtOffset,
	getArrowEditInitialState,
	buildEditArrowChanges,
	buildDeleteArrowChanges
} = await loadTsModule("src/arrowDocumentOps.ts");

/**
 * Apply a list of non-overlapping CodeMirror-style TextChangeSpec objects to a document string.
 */
function applyChanges(docText, changes) {
	const sortedDesc = [...changes].sort((a, b) => b.from - a.from || b.to - a.to);
	let result = docText;
	for (const change of sortedDesc) {
		result = result.slice(0, change.from) + change.insert + result.slice(change.to);
	}
	return result;
}

describe("scanDocumentArrowTokens", () => {
	test("skips fenced code, inline code, block math $$, and inline math $ while preserving exact offsets", () => {
		const doc = [
			"Intro {a1|#1e90ff} text.",
			"Inline code `{fakeCode|red}` and double ``{fakeCode2|blue}`` here.",
			"Inline math $\\frac{a}{b}$ and ${fakeMath1|green}$ end.",
			"```ts",
			"const x = '{fakeFence1|red}';",
			"```",
			"~~~md",
			"{fakeFence2|yellow}",
			"~~~",
			"$$",
			"\\frac{num}{den} + {fakeBlockMath|purple}",
			"$$",
			"Footer {a1} done."
		].join("\n");

		const tokens = scanDocumentArrowTokens(doc);
		assert.deepEqual(
			tokens.map((t) => t.raw),
			["{a1|#1e90ff}", "{a1}"]
		);

		for (const token of tokens) {
			assert.equal(doc.slice(token.from, token.to), token.raw);
			assert.equal(token.from, doc.indexOf(token.raw));
		}
	});

	test("does not confuse standalone dollar signs with inline math", () => {
		const doc = "Price is $5 today {p1|red} and $10 tomorrow {p1}.";
		const tokens = scanDocumentArrowTokens(doc);
		assert.deepEqual(
			tokens.map((t) => t.raw),
			["{p1|red}", "{p1}"]
		);
		assert.equal(doc.slice(tokens[0].from, tokens[0].to), "{p1|red}");
		assert.equal(doc.slice(tokens[1].from, tokens[1].to), "{p1}");
	});
});

describe("findArrowIdAtOffset", () => {
	test("finds ID on start/end/closing tags and inside box inner text", () => {
		const doc = "Before {b1|#1e90ff|box}Wrapped Box Text{/b1} middle {b1|box}Target{/b1} after.";
		const startIdx = doc.indexOf("{b1|#1e90ff|box}");
		const innerIdx = doc.indexOf("Wrapped Box Text") + 4;
		const closeIdx = doc.indexOf("{/b1}") + 2;
		const endInnerIdx = doc.indexOf("Target") + 2;
		const plainIdx = doc.indexOf("middle") + 2;

		assert.equal(findArrowIdAtOffset(doc, startIdx), "b1");
		assert.equal(findArrowIdAtOffset(doc, startIdx + 5), "b1");
		assert.equal(findArrowIdAtOffset(doc, innerIdx), "b1");
		assert.equal(findArrowIdAtOffset(doc, closeIdx), "b1");
		assert.equal(findArrowIdAtOffset(doc, endInnerIdx), "b1");
		assert.equal(findArrowIdAtOffset(doc, plainIdx), null);
		assert.equal(findArrowIdAtOffset(doc, -1), null);
		assert.equal(findArrowIdAtOffset(doc, doc.length + 1), null);
	});

	test("picks the innermost box ID when boxes are nested", () => {
		const doc = "{outer|red|box}Start {inner|blue|box}Deep{/inner} End{/outer}";
		assert.equal(findArrowIdAtOffset(doc, doc.indexOf("Deep") + 1), "inner");
		assert.equal(findArrowIdAtOffset(doc, doc.indexOf("Start") + 1), "outer");
		assert.equal(findArrowIdAtOffset(doc, doc.indexOf("End") + 1), "outer");
	});
});

describe("getArrowEditInitialState", () => {
	test("preserves empty string for auto track vs '0' for explicit track 0", () => {
		const docAuto = "Start {a1|#1e90ff|margin|style=dashed|label=Auto} ... {a1} ... {a1|no-arrow}";
		const stateAuto = getArrowEditInitialState(docAuto, "a1");
		assert.ok(stateAuto !== null);
		assert.equal(stateAuto.identifier, "a1");
		assert.equal(stateAuto.color, "#1e90ff");
		assert.equal(stateAuto.track, "");
		assert.equal(stateAuto.lineStyle, "dashed");
		assert.equal(stateAuto.label, "Auto");
		assert.equal(stateAuto.arrowhead, "default");
		assert.equal(stateAuto.endCount, 2);

		const docTrackZero = "Start {a2|#ef4444|0|arrow} ... {a2}";
		const stateZero = getArrowEditInitialState(docTrackZero, "a2");
		assert.ok(stateZero !== null);
		assert.equal(stateZero.track, "0");
		assert.equal(stateZero.arrowhead, "double");
		assert.equal(stateZero.endCount, 1);

		const docTrackKvZero = "Start {a3|#22c55e|track=0|straight,box}Hi{/a3} ... {a3|box}There{/a3}";
		const stateKvZero = getArrowEditInitialState(docTrackKvZero, "a3");
		assert.ok(stateKvZero !== null);
		assert.equal(stateKvZero.track, "0");
		assert.equal(stateKvZero.isBox, true);
		assert.equal(stateKvZero.arrowType, "straight,box");

		assert.equal(getArrowEditInitialState(docAuto, "missing"), null);
	});
});

describe("buildEditArrowChanges", () => {
	test("renames ID across start, end, and closing tags without touching code/math or other IDs", () => {
		const doc = [
			"Keep `{old|red}` and $\\frac{old}{2}$.",
			"Start {old|#1e90ff|box}Source{/old} and {other|green}.",
			"End {old|box|no-arrow|#fff}Dest{/old} and {other}."
		].join("\n");

		const changes = buildEditArrowChanges(
			doc,
			"old",
			{
				identifier: "renamed",
				color: "#1e90ff",
				type: "margin",
				isBox: true
			},
			"renamed"
		);

		const updated = applyChanges(doc, changes);
		assert.equal(
			updated,
			[
				"Keep `{old|red}` and $\\frac{old}{2}$.",
				"Start {renamed|#1e90ff|box}Source{/renamed} and {other|green}.",
				"End {renamed|box|no-arrow|#fff}Dest{/renamed} and {other}."
			].join("\n")
		);
	});

	test("edits color, lineStyle, track, and label cleanly while preserving existing opacity", () => {
		const doc = "Line 1 {a1|#1e90ff|0.6} and Line 2 {a1}";
		const changes = buildEditArrowChanges(
			doc,
			"a1",
			{
				identifier: "a1",
				color: "#ef4444",
				type: "diagonal",
				isBox: false,
				track: 0,
				lineStyle: "dashed",
				label: "Trip",
				labelOrientation: "horizontal"
			},
			"a1",
			"vertical"
		);

		const updated = applyChanges(doc, changes);
		assert.equal(
			updated,
			"Line 1 {a1|#ef4444|diagonal|0|0.6|style=dashed|label=Trip|horizontal} and Line 2 {a1}"
		);
	});

	test("toggles non-box -> box by adding closing tags and box -> non-box by removing closing tags", () => {
		const nonBoxDoc = "Alpha {a1|#1e90ff} Beta {a1|no-arrow}";
		const toBoxChanges = buildEditArrowChanges(
			nonBoxDoc,
			"a1",
			{
				identifier: "a1",
				color: "#1e90ff",
				type: "straight",
				isBox: true
			},
			"a1"
		);
		const boxedDoc = applyChanges(nonBoxDoc, toBoxChanges);
		assert.equal(boxedDoc, "Alpha {a1|#1e90ff|straight,box}{/a1} Beta {a1|box|no-arrow}{/a1}");

		const wrappedBoxDoc = "Alpha {b1|#1e90ff|box}Keep Me{/b1} Beta {b1|box}Keep Too{/b1}";
		const toNonBoxChanges = buildEditArrowChanges(
			wrappedBoxDoc,
			"b1",
			{
				identifier: "b1",
				color: "#1e90ff",
				type: "margin",
				isBox: false
			},
			"b1"
		);
		const unboxedDoc = applyChanges(wrappedBoxDoc, toNonBoxChanges);
		assert.equal(unboxedDoc, "Alpha {b1|#1e90ff}Keep Me Beta {b1}Keep Too");
	});
});

describe("buildDeleteArrowChanges", () => {
	test("preserves box inner text verbatim when deleting a box arrow", () => {
		const doc = "Before {b1|#1e90ff|box}Important Concept{/b1} and {b1|box|#fff}Related Idea{/b1} after.";
		const changes = buildDeleteArrowChanges(doc, "b1");
		const updated = applyChanges(doc, changes);
		assert.equal(updated, "Before Important Concept and Related Idea after.");
	});

	test("collapses redundant spaces around deleted non-box tags without eating indentation", () => {
		const doc = [
			"Word {a1|red} next",
			"Trailing tag {a1}",
			"{a1} Leading tag",
			"    {a1}",
			"Empty box {a2|blue|box}{/a2} middle",
			"Keep `{a1|red}` in code"
		].join("\n");

		const afterA1 = applyChanges(doc, buildDeleteArrowChanges(doc, "a1"));
		assert.equal(
			afterA1,
			[
				"Word next",
				"Trailing tag",
				"Leading tag",
				"    ",
				"Empty box {a2|blue|box}{/a2} middle",
				"Keep `{a1|red}` in code"
			].join("\n")
		);

		const afterA2 = applyChanges(afterA1, buildDeleteArrowChanges(afterA1, "a2"));
		assert.equal(
			afterA2,
			[
				"Word next",
				"Trailing tag",
				"Leading tag",
				"    ",
				"Empty box middle",
				"Keep `{a1|red}` in code"
			].join("\n")
		);
	});
});

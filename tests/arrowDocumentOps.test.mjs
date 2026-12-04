import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { EditorState } from "@codemirror/state";
import { history, undo, redo, undoDepth, redoDepth } from "@codemirror/commands";
import { loadTsModule } from "./helpers/loadTsModule.mjs";

const {
	scanDocumentArrowTokens,
	scanPlainTextArrowTokens,
	findArrowIdAtOffset,
	getArrowEditInitialState,
	buildEditArrowChanges,
	buildDeleteArrowChanges
} = await loadTsModule("src/arrowDocumentOps.ts");

const {
	applyAtomicTextChanges,
	executeEditArrow,
	executeDeleteArrow
} = await loadTsModule("src/quickInsertModal.ts");

const { parseDocArrowMeta } = await loadTsModule("src/readingViewArrows.ts");
const {
	scanLivePreviewArrowPosData,
	collectArrowIdentifierPosData
} = await loadTsModule("src/arrowsViewPlugin.ts");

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

	test("skips fenced code nested inside Markdown blockquotes and Obsidian callouts, stopping when blockquote ends", () => {
		const doc = [
			"Before {q1|#1e90ff} text.",
			"> [!note] Callout example",
			"> ```ts",
			"> const fake1 = '{quotedFence1|red}';",
			"> const fake2 = '{quotedFence1}';",
			"> ```",
			"> > ~~~md",
			"> > {nestedQuoteFence|green}",
			"> > {nestedQuoteFence}",
			"> Outside nested quote {q1} real end.",
			"> ```",
			"> {unclosedQuotedFence|purple}",
			"After blockquote ends {q2|#22c55e} and {q2}."
		].join("\n");

		const tokens = scanDocumentArrowTokens(doc);
		assert.deepEqual(
			tokens.map((t) => t.raw),
			["{q1|#1e90ff}", "{q1}", "{q2|#22c55e}", "{q2}"]
		);
		for (const token of tokens) {
			assert.equal(doc.slice(token.from, token.to), token.raw);
		}

		const meta = parseDocArrowMeta(doc);
		assert.deepEqual(Array.from(meta.keys()), ["q1", "q2"]);
	});

	test("skips fenced code nested inside unordered, ordered, and blockquote-nested lists without masking later arrows", () => {
		const doc = [
			"Start {l1|#1e90ff} text.",
			"- ~~~md",
			"  {listTildeFake|red}",
			"  {listTildeFake}",
			"  ~~~",
			"1. ```ts",
			"   const x = '{orderedListFake|green}';",
			"   ```",
			"> - ```js",
			">   const y = '{quoteListFake|purple}';",
			">   ```",
			"- ~~~",
			"  {unclosedListFake|orange}",
			"After list ends {l1} and {l2|#22c55e} to {l2}."
		].join("\n");

		const tokens = scanDocumentArrowTokens(doc);
		assert.deepEqual(
			tokens.map((t) => t.raw),
			["{l1|#1e90ff}", "{l1}", "{l2|#22c55e}", "{l2}"]
		);
		for (const token of tokens) {
			assert.equal(doc.slice(token.from, token.to), token.raw);
		}

		const cmState = EditorState.create({ doc });
		assert.deepEqual(
			scanLivePreviewArrowPosData(cmState).map((t) => doc.slice(t.from, t.to)),
			["{l1|#1e90ff}", "{l1}", "{l2|#22c55e}", "{l2}"]
		);
		assert.deepEqual(Array.from(parseDocArrowMeta(doc).keys()), ["l1", "l2"]);
	});

	test("exits list fence on dedented fence so subsequent top-level fence still masks code, and ignores 4-space indented closing fences", () => {
		const dedentedDoc = [
			"- ```",
			"  inside",
			"```",
			"{x|red}",
			"{x}",
			"```",
			"Real {ok|#1e90ff} and {ok}."
		].join("\n");

		assert.deepEqual(
			scanDocumentArrowTokens(dedentedDoc).map((t) => t.raw),
			["{ok|#1e90ff}", "{ok}"]
		);

		const indentedCloseDoc = [
			"```md",
			"    ```",
			"{stillCode|red}",
			"```",
			"After {ok2|#22c55e} and {ok2}."
		].join("\n");

		assert.deepEqual(
			scanDocumentArrowTokens(indentedCloseDoc).map((t) => t.raw),
			["{ok2|#22c55e}", "{ok2}"]
		);

		const fourSpaceOpeningDoc = [
			"    ~~~",
			"Paragraph {a1|#1e90ff} after 4-space tilde line.",
			">     ~~~",
			"Paragraph {a1} after blockquote 4-space tilde line.",
			"-     ~~~",
			"Paragraph {a2|#ef4444} after list 5-space tilde line.",
			"   ~~~",
			"{valid3SpaceFence|purple}",
			"   ~~~",
			"Final {a2} end."
		].join("\n");

		assert.deepEqual(
			scanDocumentArrowTokens(fourSpaceOpeningDoc).map((t) => t.raw),
			["{a1|#1e90ff}", "{a1}", "{a2|#ef4444}", "{a2}"]
		);

		const nestedListContinuationFenceDoc = [
			"Intro {n1|#1e90ff} start.",
			"- item",
			"  - nested",
			"    ~~~",
			"    {fake|red} {fake}",
			"    ~~~",
			"> - quoted item",
			">   - quoted nested",
			">     ```ts",
			">     const z = '{quotedNestedFake|green}';",
			">     ```",
			"Outro {n1} end."
		].join("\n");

		assert.deepEqual(
			scanDocumentArrowTokens(nestedListContinuationFenceDoc).map((t) => t.raw),
			["{n1|#1e90ff}", "{n1}"]
		);

		const quoteInsideNestedListDoc = [
			"- outer",
			"  - > ```",
			"    > {fake|red} {fake}",
			"    > ```",
			"After {real|red} {real}"
		].join("\n");

		assert.deepEqual(
			scanDocumentArrowTokens(quoteInsideNestedListDoc).map((t) => t.raw),
			["{real|red}", "{real}"]
		);
	});

	test("excludes CommonMark four-space indented code blocks while keeping indented paragraph continuations", () => {
		const doc = [
			"    {startIndentedFake|red} {startIndentedFake}",
			"",
			"Paragraph {p1|#1e90ff} line",
			"    {p1} continuation inside paragraph",
			"",
			"    const fake = '{blankIndentedFake|green}';",
			"    const fake2 = '{blankIndentedFake}';",
			"",
			"# Heading",
			"    {headingIndentedFake|purple}",
			"Setext Heading 1",
			"=======",
			"    {setextEqFake|red} {setextEqFake}",
			"Setext Heading 2",
			"---",
			"    {setextDashFake|red}",
			"***",
			"    {thematicBreakFake|red}",
			"$$",
			"x = 1",
			"$$",
			"    {postMathFake|red}",
			">     {quoteIndentedFake|orange}",
			"-     {listIndentedFake|blue}",
			"After {p2|#22c55e} and {p2}."
		].join("\n");

		const tokens = scanDocumentArrowTokens(doc);
		assert.deepEqual(
			tokens.map((t) => t.raw),
			["{p1|#1e90ff}", "{p1}", "{p2|#22c55e}", "{p2}"]
		);
		for (const token of tokens) {
			assert.equal(doc.slice(token.from, token.to), token.raw);
		}

		// Per CommonMark §5.2, an ordered list marker other than `1.` cannot interrupt a paragraph
		const paragraphWithNumeral = [
			"Paragraph",
			"2.     {x|red} {x}"
		].join("\n");
		assert.deepEqual(
			scanDocumentArrowTokens(paragraphWithNumeral).map((t) => t.raw),
			["{x|red}", "{x}"]
		);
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

	test("Live Preview and Reading View both delegate note-text scanning to scanDocumentArrowTokens with identical exclusions", () => {
		const doc = [
			"Real {rv1|#1e90ff|style=dashed} start.",
			"```ts",
			"const a = '{backtickFenceFake|red}';",
			"const b = '{backtickFenceFake}';",
			"```",
			"~~~md",
			"{tildeFake|red} and {tildeFake}",
			"~~~",
			"Inline math ${inlineMathFake|green}$ and ${inlineMathFake}$.",
			"$$",
			"{blockMathFake|purple} + {blockMathFake}",
			"$$",
			"Backtick `{inlineCodeFake|blue}` and `{inlineCodeFake}`.",
			"Real {rv1} end."
		].join("\n");

		const cmState = EditorState.create({ doc });
		const livePreviewTokens = scanLivePreviewArrowPosData(cmState);
		assert.deepEqual(
			livePreviewTokens.map((t) => doc.slice(t.from, t.to)),
			["{rv1|#1e90ff|style=dashed}", "{rv1}"]
		);

		const meta = parseDocArrowMeta(doc);
		assert.deepEqual(Array.from(meta.keys()), ["rv1"]);
		const rv1 = meta.get("rv1");
		assert.ok(rv1);
		assert.equal(rv1.start.identifier, "rv1");
		assert.equal(rv1.ends.length, 1);
		assert.equal(rv1.startBeforeEnd, true);
	});

	test("duplicate non-box start tags consistently keep the first start across Live Preview, Reading View, and Document Ops", () => {
		const doc = "First {dup|#1e90ff|dashed} second {dup|#ef4444|dotted} third {dup}.";

		const cmState = EditorState.create({ doc });
		const lpCollections = collectArrowIdentifierPosData(scanLivePreviewArrowPosData(cmState));
		assert.equal(lpCollections.length, 1);
		assert.equal(lpCollections[0].start?.arrowData.color, "#1e90ff");
		assert.equal(lpCollections[0].ends.length, 2);

		const rvMeta = parseDocArrowMeta(doc).get("dup");
		assert.ok(rvMeta);
		assert.equal(rvMeta.start.color, "#1e90ff");
		assert.equal(rvMeta.ends.length, 2);

		const editInitial = getArrowEditInitialState(doc, "dup");
		assert.ok(editInitial);
		assert.equal(editInitial.color, "#1e90ff");
		assert.equal(editInitial.endCount, 2);
	});

	test("scanPlainTextArrowTokens shares identical token extraction and empty-identifier filtering for Reading View DOM text nodes", () => {
		const rendered = "Valid {rv1|#1e90ff|style=dashed} skip {|red} skip {   } and end {rv1}.";
		const plainTokens = scanPlainTextArrowTokens(rendered);
		const docTokens = scanDocumentArrowTokens(rendered);
		assert.deepEqual(
			plainTokens.map((t) => ({ from: t.from, to: t.to, raw: t.raw, id: t.data.identifier })),
			docTokens.map((t) => ({ from: t.from, to: t.to, raw: t.raw, id: t.data.identifier }))
		);
		assert.deepEqual(
			plainTokens.map((t) => t.raw),
			["{rv1|#1e90ff|style=dashed}", "{rv1}"]
		);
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

function createCM6BackedEditor(initialDoc) {
	let state = EditorState.create({
		doc: initialDoc,
		extensions: [history()]
	});
	let dispatchCount = 0;
	let replaceRangeCount = 0;

	const dispatch = (trOrSpec) => {
		dispatchCount += 1;
		if (trOrSpec && typeof trOrSpec === "object" && "state" in trOrSpec && trOrSpec.state) {
			state = trOrSpec.state;
		} else {
			state = state.update(trOrSpec).state;
		}
	};

	const editor = {
		cm: {
			dispatch
		},
		getValue: () => state.doc.toString(),
		replaceRange: () => {
			replaceRangeCount += 1;
			throw new Error("replaceRange fallback must not run when CM6 dispatch is available");
		}
	};

	return {
		editor,
		getState: () => state,
		getDoc: () => state.doc.toString(),
		getDispatchCount: () => dispatchCount,
		getReplaceRangeCount: () => replaceRangeCount,
		runUndo: () => undo({ state, dispatch }),
		runRedo: () => redo({ state, dispatch })
	};
}

describe("CodeMirror 6 atomic transaction undo/redo (production dispatch)", () => {
	test("executeEditArrow renames and updates multi-endpoint box arrow in a single CM6 undo/redo step", () => {
		const original = [
			"Keep `{a1|#1e90ff}` and $\\frac{a1}{2}$ untouched.",
			"Source {a1|#1e90ff|straight,box}Pump A{/a1} and {other|green}Ref{/other}.",
			"Target 1 {a1|box}Valve 1{/a1}",
			"Target 2 {a1|box|no-arrow|#93c5fd}Valve 2{/a1}"
		].join("\n");

		const host = createCM6BackedEditor(original);
		const applied = executeEditArrow(
			host.editor,
			"a1",
			{
				identifier: "flow1",
				color: "#ef4444",
				boxColor: "#fca5a5",
				type: "diagonal",
				isBox: true,
				lineStyle: "dashed",
				label: "Alarm"
			},
			"flow1",
			"horizontal"
		);

		assert.equal(applied, "applied");
		assert.equal(host.getDispatchCount(), 1);
		assert.equal(host.getReplaceRangeCount(), 0);
		assert.equal(undoDepth(host.getState()), 1);
		assert.equal(redoDepth(host.getState()), 0);

		const editedExpected = [
			"Keep `{a1|#1e90ff}` and $\\frac{a1}{2}$ untouched.",
			"Source {flow1|#ef4444, #fca5a5|diagonal,box|style=dashed|label=Alarm}Pump A{/flow1} and {other|green}Ref{/other}.",
			"Target 1 {flow1|box}Valve 1{/flow1}",
			"Target 2 {flow1|box|no-arrow|#93c5fd}Valve 2{/flow1}"
		].join("\n");
		assert.equal(host.getDoc(), editedExpected);

		// Single-step undo reverts start, both ends, and all three closing tags simultaneously
		assert.equal(host.runUndo(), true);
		assert.equal(host.getDoc(), original);
		assert.equal(undoDepth(host.getState()), 0);
		assert.equal(redoDepth(host.getState()), 1);

		// Single-step redo restores all edited tags simultaneously
		assert.equal(host.runRedo(), true);
		assert.equal(host.getDoc(), editedExpected);
		assert.equal(undoDepth(host.getState()), 1);
		assert.equal(redoDepth(host.getState()), 0);
	});

	test("executeDeleteArrow removes start, multiple ends, and box closings in one CM6 undo/redo step", () => {
		const original = [
			"Before {b1|#1e90ff|box}Primary Node{/b1} middle.",
			"Second {b1|box|#fff}Secondary Node{/b1} and {b1|no-arrow} trailing.",
			"Code `{b1|#1e90ff|box}stay{/b1}` stays."
		].join("\n");

		const host = createCM6BackedEditor(original);
		const deleted = executeDeleteArrow(host.editor, "b1");

		assert.equal(deleted, true);
		assert.equal(host.getDispatchCount(), 1);
		assert.equal(host.getReplaceRangeCount(), 0);
		assert.equal(undoDepth(host.getState()), 1);

		const deletedExpected = [
			"Before Primary Node middle.",
			"Second Secondary Node and trailing.",
			"Code `{b1|#1e90ff|box}stay{/b1}` stays."
		].join("\n");
		assert.equal(host.getDoc(), deletedExpected);

		assert.equal(host.runUndo(), true);
		assert.equal(host.getDoc(), original);
		assert.equal(undoDepth(host.getState()), 0);
		assert.equal(redoDepth(host.getState()), 1);

		assert.equal(host.runRedo(), true);
		assert.equal(host.getDoc(), deletedExpected);
		assert.equal(undoDepth(host.getState()), 1);
		assert.equal(redoDepth(host.getState()), 0);
	});

	test("fails closed without partial edits when CM6 cm.dispatch is unavailable", () => {
		const original = "Alpha {d1|#1e90ff} Beta {d1}";
		let replaceRangeCalled = false;
		let transactionCalled = false;
		const nonCm6Editor = {
			getValue: () => original,
			transaction: () => {
				transactionCalled = true;
			},
			replaceRange: () => {
				replaceRangeCalled = true;
			}
		};

		assert.equal(
			executeEditArrow(
				nonCm6Editor,
				"d1",
				{ identifier: "d2", color: "#ef4444", type: "margin", isBox: false },
				"d2"
			),
			"unavailable"
		);
		assert.equal(executeDeleteArrow(nonCm6Editor, "d1"), false);
		assert.equal(replaceRangeCalled, false);
		assert.equal(transactionCalled, false);
	});

	test("applyAtomicTextChanges is a no-op for empty change lists and returns false", () => {
		const host = createCM6BackedEditor("Plain text");
		assert.equal(applyAtomicTextChanges(host.editor, []), false);
		assert.equal(host.getDispatchCount(), 0);
		assert.equal(undoDepth(host.getState()), 0);
	});
});

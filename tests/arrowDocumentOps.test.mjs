import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { EditorState } from "@codemirror/state";
import { history, undo, redo, undoDepth, redoDepth } from "@codemirror/commands";
import { loadTsModule } from "./helpers/loadTsModule.mjs";

const {
	scanDocumentArrowTokens,
	scanPlainTextArrowTokens,
	analyzeDocumentSnapshot,
	analyzeDocumentArrowTokens,
	getLineNumberAtOffset,
	pairBoxTokensWithinBlocks,
	findArrowIdAtOffset,
	findAllArrowIdsAtOffset,
	getArrowEditInitialState,
	buildEditArrowChanges,
	buildDeleteArrowChanges,
	analyzeDocumentArrows,
	analyzeDocumentArrowsFromTokens,
	getVisibleDiagnostics,
	resolveGroupBranchRefs,
	validateBranchRefAgainstDoc,
	validateReconnectRange,
	buildReconnectArrowChanges,
	buildDeleteBranchChanges,
	buildGuidedRepairChanges,
	validateConnectRange,
	buildConnectArrowChanges,
	getBlockIdAtOffset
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

// ============================================================================
// Phase 2 Tests: Block-Bounded Pairing, Diagnostics, Lossless Reconnect, Repairs & Undo Isolation
// ============================================================================

describe("Phase 2 block-bounded legacy box pairing (D02 / Refinement C / Guardrail #4)", () => {
	test("preserves intra-paragraph soft newlines, hard breaks, list continuations, and same-depth quotes while isolating cross-block boundaries", () => {
		const validCases = [
			"Soft newline {s1|#1e90ff|box}Line one\nLine two{/s1} end -> {s1}.",
			"Hard two-space {h1|#1e90ff|box}First  \nSecond{/h1} end -> {h1}.",
			"Hard backslash {b1|#1e90ff|box}First\\\nSecond{/b1} end -> {b1}.",
			"- List item {l1|#1e90ff|box}line one\n  continued line{/l1} -> {l1}.",
			"> Quote {q1|#1e90ff|box}quote line one\n> quote line two{/q1} -> {q1}."
		];

		for (const doc of validCases) {
			const report = analyzeDocumentArrows(doc);
			assert.equal(
				report.diagnostics.length,
				0,
				`Expected 0 diagnostics for valid intra-block box: ${doc}`
			);
		}

		// Cross-block boundaries MUST isolate unclosed boxes rather than stealing closings
		const crossBlockDocs = [
			"Para 1 {x1|#1e90ff|box}unclosed\n\nPara 2 {x1|box}text{/x1}",
			"Para 1 {x1|#1e90ff|box}unclosed\n# Heading\nNext {x1|box}ok{/x1}",
			"- Item 1 {x1|#1e90ff|box}unclosed\n- Item 2 {/x1}",
			"> Outer {x1|#1e90ff|box}unclosed\n> > Inner nested {/x1}",
			"Before {x1|#1e90ff|box}unclosed\n---\nAfter {/x1}",
			"Before {x1|#1e90ff|box}unclosed\n\n```ts\nconst ignored = '{/x1}';\n```\nAfter {/x1}"
		];

		for (const doc of crossBlockDocs) {
			const report = analyzeDocumentArrows(doc);
			assert.ok(
				report.diagnostics.some((d) => d.code === "unclosed-box"),
				`Expected unclosed-box across boundary in:\n${doc}`
			);
		}
	});
});

describe("Phase 2 structural diagnostics & Layer 2 suppression (R04 / D02 / Refinement E)", () => {
	test("identifies all 6 structural diagnostics while accepting non-box point tags, bare braces, and ignoring code/math", () => {
		const doc = [
			"Valid point pair: Alpha {ok1|#1e90ff} and Beta {ok1}.",
			"Standalone non-box point does not trigger empty-box or unclosed-box.",
			"Valid multi with {} bare prose braces.",
			"`{fakeOrphan}` and $$\\frac{1}{2} + {fakeBox|box}$$",
			"Unpaired source here {up1|#22c55e}.",
			"Orphan ends: first {orp1} and second {orp1}.",
			"Duplicate start A {dup1|#ef4444} and duplicate B {dup1|#a855f7} and end {dup1}.",
			"Unclosed box {ub1|#1e90ff|box}never closed.",
			"Stray closing {/stray1} in prose.",
			"Empty box {emp1|#f59e0b|box}{/emp1} end {emp1}."
		].join("\n");

		const report = analyzeDocumentArrows(doc);
		const codes = report.diagnostics.map((d) => `${d.code}:${d.arrowId}`).sort();
		assert.deepEqual(codes, [
			"duplicate-start:dup1",
			"empty-box:emp1",
			"orphan-end:orp1",
			"stray-box-closing:stray1",
			"unclosed-box:ub1",
			"unpaired-start:up1"
		]);

		// Layer 2: empty-box suppressed ONLY when focused cursor is inside [open.to, close.from]
		const emptyDiag = report.diagnostics.find((d) => d.code === "empty-box");
		assert.ok(emptyDiag?.emptyInnerRange);
		const innerOffset = emptyDiag.emptyInnerRange.from;

		const suppressed = getVisibleDiagnostics(report, innerOffset, innerOffset, true);
		assert.equal(suppressed.some((d) => d.code === "empty-box"), false);

		const revealedOnBlur = getVisibleDiagnostics(report, innerOffset, innerOffset, false);
		assert.equal(revealedOnBlur.some((d) => d.code === "empty-box"), true);

		const revealedOutside = getVisibleDiagnostics(report, 0, 0, true);
		assert.equal(revealedOutside.some((d) => d.code === "empty-box"), true);
	});

	test("findAllArrowIdsAtOffset returns all nested and co-located arrow IDs", () => {
		const doc = "Outer {a1|#1e90ff|box}inner {a2|#ef4444|box}Core{/a2} tail{/a1}.";
		const coreOffset = doc.indexOf("Core") + 2;
		assert.deepEqual(findAllArrowIdsAtOffset(doc, coreOffset), ["a2", "a1"]);
	});

	test("unmatched backtick cannot mask arrows across ATX heading, whitespace-only blank line, or list/quote interruptions", () => {
		// Exact repro: unmatched backtick before ATX heading + trailing backtick after heading
		const headingDoc = ["Example `", "# Heading {a|#ff0000}", "Trailing `"].join("\n");
		const headingDiag = analyzeDocumentArrows(headingDoc);
		assert.deepEqual(
			headingDiag.diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["unpaired-start:a"]
		);

		// Whitespace-only blank line must terminate inline-code span
		const blankLineDoc = ["Example `", "   ", "Next line {b|#22c55e}", "Trailing `"].join("\n");
		const blankDiag = analyzeDocumentArrows(blankLineDoc);
		assert.deepEqual(
			blankDiag.diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["unpaired-start:b"]
		);

		// List interruption must terminate inline-code span
		const listDoc = ["Intro `", "- Item {c|#3b82f6}", "Trailing `"].join("\n");
		const listDiag = analyzeDocumentArrows(listDoc);
		assert.deepEqual(
			listDiag.diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["unpaired-start:c"]
		);

		// Same-paragraph multi-line inline code span remains excluded
		const sameParaDoc = ["Alpha `code {ignored|#ff0000}", "still code` Beta"].join("\n");
		const sameParaDiag = analyzeDocumentArrows(sameParaDoc);
		assert.equal(sameParaDiag.diagnostics.length, 0);
		assert.equal(sameParaDiag.groups.length, 0);
	});

	test("unmatched $$ cannot cross blank lines or swallow fenced code blocks to mask later diagnostics", () => {
		const doc = [
			"Price $$",
			"",
			"~~~text",
			"$$",
			"{fake}",
			"~~~",
			"",
			"{real|#22c55e}"
		].join("\n");
		const report = analyzeDocumentArrows(doc);
		assert.deepEqual(
			report.diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["unpaired-start:real"]
		);

		// Standalone multi-line $$ math containing negative LaTeX terms (- x) still excludes tokens cleanly
		const validMathDoc = ["$$", "- x + {fakeMath|#ff0000}", "$$", "Real {ok|#22c55e} -> {ok}"].join("\n");
		const validMathReport = analyzeDocumentArrows(validMathDoc);
		assert.equal(validMathReport.diagnostics.length, 0);
		assert.deepEqual(validMathReport.groups.map((g) => g.arrowId), ["ok"]);

		// Closed display math containing blank lines remains masked cleanly
		const blankInsideMathDoc = ["$$", "x", "", "{a1}", "y", "$$"].join("\n");
		assert.equal(scanDocumentArrowTokens(blankInsideMathDoc).length, 0);
		assert.equal(analyzeDocumentArrows(blankInsideMathDoc).diagnostics.length, 0);

		const alignedSingleParaMathDoc = ["$$ \\begin{aligned}", "x", "{a2}", "\\end{aligned} $$"].join("\n");
		assert.equal(scanDocumentArrowTokens(alignedSingleParaMathDoc).length, 0);
		assert.equal(analyzeDocumentArrows(alignedSingleParaMathDoc).diagnostics.length, 0);

		const lineStartWithBlankAndStandaloneCloseDoc = ["$$x", "", "\\text{example}", "$$"].join("\n");
		assert.equal(scanDocumentArrowTokens(lineStartWithBlankAndStandaloneCloseDoc).length, 0);
		assert.equal(analyzeDocumentArrows(lineStartWithBlankAndStandaloneCloseDoc).diagnostics.length, 0);

		const lineStartBlankUnmatchedInlineCloseDoc = ["$$x", "", "{lost}", "", "Before $$y$$"].join("\n");
		assert.deepEqual(
			analyzeDocumentArrows(lineStartBlankUnmatchedInlineCloseDoc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["orphan-end:lost"]
		);

		const alignedNegativeTermDoc = ["$$ \\begin{aligned}", "- x + {term} &= 0", "\\end{aligned} $$"].join("\n");
		assert.equal(scanDocumentArrowTokens(alignedNegativeTermDoc).length, 0);
		assert.equal(analyzeDocumentArrows(alignedNegativeTermDoc).diagnostics.length, 0);

		const alignedUnclosedBlankDoc = ["$$ x + y", "", "- {real|red}"].join("\n");
		assert.deepEqual(
			analyzeDocumentArrows(alignedUnclosedBlankDoc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["unpaired-start:real"]
		);

		const midLineUnmatchedMathListDoc = ["Price $$", "- List {real|red}", "Other $$"].join("\n");
		assert.deepEqual(
			analyzeDocumentArrows(midLineUnmatchedMathListDoc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["unpaired-start:real"]
		);

		// SC-03: Standalone unclosed $$ crosses blank line through EOF per Mac host ground truth
		const inlineFalseCloseDoc = ["$$", "", "{lost}", "", "Before $$x$$ after"].join("\n");
		assert.deepEqual(
			analyzeDocumentArrows(inlineFalseCloseDoc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			[]
		);

		// Display math delimiters with trailing spaces/tabs remain valid
		const trailingSpaceMathDoc = ["$$  ", "{fake|red}", "$$  "].join("\n");
		assert.equal(scanDocumentArrowTokens(trailingSpaceMathDoc).length, 0);
		assert.equal(analyzeDocumentArrows(trailingSpaceMathDoc).diagnostics.length, 0);

		// SC-04: Second standalone $$ closes math, exposing {fake} orphan, while ~~~ excludes {real} through EOF
		const unmatchedStandaloneMathDoc = ["$$", "", "~~~text", "$$", "{fake}", "~~~", "", "{real|#22c55e}"].join("\n");
		assert.deepEqual(
			analyzeDocumentArrows(unmatchedStandaloneMathDoc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["orphan-end:fake"]
		);

		// Contiguous closed display math containing ~~~ or ``` remains masked cleanly
		const tildeInsideClosedMathDoc = ["$$", "{fake|red}", "~~~", "$$"].join("\n");
		assert.equal(scanDocumentArrowTokens(tildeInsideClosedMathDoc).length, 0);
		assert.equal(analyzeDocumentArrows(tildeInsideClosedMathDoc).diagnostics.length, 0);

		const backtickInsideClosedMathDoc = ["$$", "{fake|red}", "```", "$$"].join("\n");
		assert.equal(scanDocumentArrowTokens(backtickInsideClosedMathDoc).length, 0);
		assert.equal(analyzeDocumentArrows(backtickInsideClosedMathDoc).diagnostics.length, 0);
	});

	test("literal outer braces containing excluded inline code or math never produce false orphan diagnostics", () => {
		const doc = [
			"Set notation: {`{a1}`}",
			"Set notation: {$x_{a2}$}",
			"Set notation: {prefix `{a3}`}",
			"Set notation: {` `}"
		].join("\n");
		const report = analyzeDocumentArrows(doc);
		assert.equal(scanDocumentArrowTokens(doc).length, 0);
		assert.equal(report.diagnostics.length, 0);
	});

	test("currency amounts like $5 ... ($10) never swallow intervening arrow diagnostics as inline math", () => {
		const doc = "Paid $5 for {a1|#22c55e}, then ($10) for shipping.";
		const report = analyzeDocumentArrows(doc);
		assert.deepEqual(
			report.diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["unpaired-start:a1"]
		);

		const mathDoc = "Formula ($x + {fakeMath|#ff0000}$) and $5 + 10$ plus {real|#1e90ff} -> {real}.";
		const mathReport = analyzeDocumentArrows(mathDoc);
		assert.equal(mathReport.diagnostics.length, 0);
		assert.deepEqual(mathReport.groups.map((g) => g.arrowId), ["real"]);

		// Mixed currency `$5` followed by real `$x$` or `($x$)` must not swallow intervening diagnostics
		const currencyThenMathDoc = "$5, then {end-real}, then $x$";
		assert.deepEqual(
			analyzeDocumentArrows(currencyThenMathDoc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["orphan-end:end-real"]
		);

		const currencyThenParenMathDoc = "$5, then {end-real}, then ($x + {fakeMath|red}$)";
		assert.deepEqual(
			analyzeDocumentArrows(currencyThenParenMathDoc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["orphan-end:end-real"]
		);

		const currencyThenDigitMathDoc = "$5, then {end-real}, then $10 + {fakeMath|red}$";
		assert.deepEqual(
			analyzeDocumentArrows(currencyThenDigitMathDoc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["orphan-end:end-real"]
		);

		const parenAndEscapedDollarMathDoc = "$($ and $a + \\$5 + {fakeMath|red}$";
		assert.equal(scanDocumentArrowTokens(parenAndEscapedDollarMathDoc).length, 0);
		assert.equal(analyzeDocumentArrows(parenAndEscapedDollarMathDoc).diagnostics.length, 0);

		const boldAndDelimitedMathDoc = "Paid $5 for {a1|red}. Formula **$x+{fake|red}$**.";
		assert.deepEqual(
			analyzeDocumentArrows(boldAndDelimitedMathDoc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["unpaired-start:a1"]
		);

		const wrappedMathDoc = "Paid $5 for {a1|red}. *$x+{fake|red}$* _$y+{fake2|red}$_ <b>$z+{fake3|red}$</b>";
		assert.deepEqual(
			analyzeDocumentArrows(wrappedMathDoc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["unpaired-start:a1"]
		);

		const starEndingMathDoc = "Formula **$f^*$** and $f^*$-algebra plus $x+{fake|red}$";
		assert.equal(scanDocumentArrowTokens(starEndingMathDoc).length, 0);
		assert.equal(analyzeDocumentArrows(starEndingMathDoc).diagnostics.length, 0);

		const punctAndClosingBeforeMathDoc = [
			"Paid $5 for {real|red}!$x+{fake|red}$.",
			"Paid $5 for {real2|red}%$x+{fake2|red}$.",
			"Paid $5 for {real3|red}$x+{fake3|red}$.",
			"Paid $5 for {real4|red}(note)$x+{fake4|red}$."
		].join("\n");
		assert.deepEqual(
			analyzeDocumentArrows(punctAndClosingBeforeMathDoc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			[
				"unpaired-start:real",
				"unpaired-start:real2",
				"unpaired-start:real3",
				"unpaired-start:real4"
			]
		);

		const validAdjacentSuffixMathDoc = "$n!$ and $50\\%$ and $n$th and $m$th and $x+{fake|red}!$th plus ค่า$x+{fake|red}$คือ";
		assert.equal(scanDocumentArrowTokens(validAdjacentSuffixMathDoc).length, 0);
		assert.equal(analyzeDocumentArrows(validAdjacentSuffixMathDoc).diagnostics.length, 0);

		const currencyThenFactorialSuffixDoc = "Paid $5 for {real|red}!$x+{fake|red}$!";
		assert.deepEqual(
			analyzeDocumentArrows(currencyThenFactorialSuffixDoc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["unpaired-start:real"]
		);

		const standaloneFactorialSuffixDoc = "$x+{fake|red}!$th";
		assert.equal(scanDocumentArrowTokens(standaloneFactorialSuffixDoc).length, 0);
		assert.equal(analyzeDocumentArrows(standaloneFactorialSuffixDoc).diagnostics.length, 0);

		const suffixFollowedByLiteralDollarDoc = "$x+{fake|red}$th$ per item";
		assert.equal(scanDocumentArrowTokens(suffixFollowedByLiteralDollarDoc).length, 0);
		assert.equal(analyzeDocumentArrows(suffixFollowedByLiteralDollarDoc).diagnostics.length, 0);

		const factorialSuffixLiteralDollarDoc = "$x+{fake|red}!$th$ per item";
		assert.equal(scanDocumentArrowTokens(factorialSuffixLiteralDollarDoc).length, 0);
		assert.equal(analyzeDocumentArrows(factorialSuffixLiteralDollarDoc).diagnostics.length, 0);

		const numericListMathDoc = "$5, 6, 7$";
		assert.equal(scanDocumentArrowTokens(numericListMathDoc).length, 0);
		assert.equal(analyzeDocumentArrows(numericListMathDoc).diagnostics.length, 0);
	});

	test("HTML <code> and <pre><code> elements are excluded from tokens and diagnostics identically to backtick code", () => {
		const inlineHtmlDoc = "Use <code>{fake|color=red}</code> here.";
		assert.equal(scanDocumentArrowTokens(inlineHtmlDoc).length, 0);
		assert.equal(analyzeDocumentArrows(inlineHtmlDoc).diagnostics.length, 0);

		const preHtmlDoc = "<pre><code>{fake|color=red}</code></pre>";
		assert.equal(scanDocumentArrowTokens(preHtmlDoc).length, 0);
		assert.equal(analyzeDocumentArrows(preHtmlDoc).diagnostics.length, 0);

		const multiPreDoc = [
			'<PRE class="demo">',
			"",
			"{fakePre|red}",
			"</PRE>",
			"<script>{fakeScript|red}</script>",
			"<style>{fakeStyle|red}</style>",
			"<textarea>\n~~~\n</textarea>",
			"<!--\n~~~\n-->",
			"Real {ok|#1e90ff} -> {ok}."
		].join("\n");
		const multiReport = analyzeDocumentArrows(multiPreDoc);
		assert.equal(multiReport.diagnostics.length, 0);
		assert.deepEqual(multiReport.groups.map((g) => g.arrowId), ["ok"]);

		const textareaThenOrphanDoc = ["<textarea>", "~~~", "</textarea>", "", "{end-real}"].join("\n");
		assert.deepEqual(
			analyzeDocumentArrows(textareaThenOrphanDoc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["orphan-end:end-real"]
		);

		const unclosedTextareaDoc = "<textarea>\n{ghostTextarea|red}\n";
		assert.equal(scanDocumentArrowTokens(unclosedTextareaDoc).length, 0);
		assert.equal(analyzeDocumentArrows(unclosedTextareaDoc).diagnostics.length, 0);

		const commentThenOrphanDoc = ["<!--", "~~~", "-->", "", "{end-real}"].join("\n");
		assert.deepEqual(
			analyzeDocumentArrows(commentThenOrphanDoc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["orphan-end:end-real"]
		);

		const inlineHtmlCommentDoc = "Text <!-- {fakeComment|red} --> tail";
		assert.equal(scanDocumentArrowTokens(inlineHtmlCommentDoc).length, 0);
		assert.equal(analyzeDocumentArrows(inlineHtmlCommentDoc).diagnostics.length, 0);

		const unclosedCodeDoc = ["Example <code>unclosed", "", "{real|#22c55e}"].join("\n");
		assert.deepEqual(
			analyzeDocumentArrows(unclosedCodeDoc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["unpaired-start:real"]
		);

		// CommonMark §4.6 Type 1 unclosed HTML blocks extend to EOF or enclosing container exit
		const unclosedPreDoc = "<pre>\n{ghost|red}\n";
		assert.equal(scanDocumentArrowTokens(unclosedPreDoc).length, 0);
		assert.equal(analyzeDocumentArrows(unclosedPreDoc).diagnostics.length, 0);

		const unclosedScriptDoc = "<script>\n// {ghostJs|red}\n";
		assert.equal(scanDocumentArrowTokens(unclosedScriptDoc).length, 0);
		assert.equal(analyzeDocumentArrows(unclosedScriptDoc).diagnostics.length, 0);

		// SC-05: Unclosed Type 1 <pre> inside blockquote conservatively suppresses through EOF
		const quoteUnclosedPreDoc = ["> <pre>", "> {ghostQuote|red}", "", "{real|#22c55e}"].join("\n");
		assert.deepEqual(
			analyzeDocumentArrows(quoteUnclosedPreDoc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			[]
		);

		// CommonMark §5.1 lazy blockquote continuation keeps multiline inline spans masked
		const lazyQuoteBacktickDoc = ["> Inline `code", "{fake|red} still code`", "", "{real|#22c55e}"].join("\n");
		assert.deepEqual(
			analyzeDocumentArrows(lazyQuoteBacktickDoc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["unpaired-start:real"]
		);

		const lazyQuoteHtmlDoc = ["> Inline <code>html", "{fakeHtml|red}</code>", "", "{realHtml|#22c55e}"].join("\n");
		assert.deepEqual(
			analyzeDocumentArrows(lazyQuoteHtmlDoc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["unpaired-start:realHtml"]
		);

		// Backslash-escaped HTML tag opener is literal text, not an excluded element
		const escapedHtmlOpenDoc = "\\<code>{realEscaped|red}</code>";
		assert.deepEqual(
			analyzeDocumentArrows(escapedHtmlOpenDoc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["unpaired-start:realEscaped"]
		);

		// Double backslash leaves `<code>` unescaped and therefore excluded
		const escapedBackslashHtmlDoc = "\\\\<code>{fakeEscaped|red}</code>";
		assert.equal(scanDocumentArrowTokens(escapedBackslashHtmlDoc).length, 0);
		assert.equal(analyzeDocumentArrows(escapedBackslashHtmlDoc).diagnostics.length, 0);

		// Long opening tags (>512 chars), quoted `>` in attributes, and non-nesting <script> remain safely excluded
		const longAttrHtmlDoc = `<code class="${"x".repeat(520)}">{fakeLong|red}</code>`;
		assert.equal(scanDocumentArrowTokens(longAttrHtmlDoc).length, 0);
		assert.equal(analyzeDocumentArrows(longAttrHtmlDoc).diagnostics.length, 0);

		const nestedLongHtmlDoc = `<code data-expr="a > b" class="${"y".repeat(600)}"><code class="${"z".repeat(300)}">{fakeNestedLong|red}</code></code>`;
		assert.equal(scanDocumentArrowTokens(nestedLongHtmlDoc).length, 0);
		assert.equal(analyzeDocumentArrows(nestedLongHtmlDoc).diagnostics.length, 0);

		const scriptNonNestingDoc = `<script>const s = "<script>{fakeJs|red}";</script>{realAfterScript|#22c55e}`;
		assert.deepEqual(
			analyzeDocumentArrows(scriptNonNestingDoc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["unpaired-start:realAfterScript"]
		);

		// Standalone CR (\r) line endings match LF and CRLF behavior
		const crFenceOnlyDoc = "Intro\r\r~~~\r{fake|red}\r~~~\r";
		assert.equal(scanDocumentArrowTokens(crFenceOnlyDoc).length, 0);
		assert.equal(analyzeDocumentArrows(crFenceOnlyDoc).diagnostics.length, 0);

		const crFencePlusRealDoc = "Intro\r\r~~~\r{fake|red}\r~~~\r\r{real|#22c55e}";
		const crFencePlusRealReport = analyzeDocumentArrows(crFencePlusRealDoc);
		assert.deepEqual(
			crFencePlusRealReport.diagnostics.map((d) => `${d.code}:${d.arrowId}@L${d.line}`),
			["unpaired-start:real@L7"]
		);
		assert.equal(
			getLineNumberAtOffset(crFencePlusRealDoc, crFencePlusRealDoc.indexOf("{real")),
			7
		);

		const crIndentedAndMathDoc = "Intro\r\r    {indentedFake|red}\r\r$$\r{mathFake|red}\r$$\r\r{realCr|#22c55e}";
		assert.deepEqual(
			analyzeDocumentArrows(crIndentedAndMathDoc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["unpaired-start:realCr"]
		);

		// Currency/unmatched `$` or `$$` never closes across or inside inline code or HTML `<code>`
		const currencyBeforeCodeDoc = "Price $5, {lost} and code `$x {fake}`";
		assert.deepEqual(
			analyzeDocumentArrows(currencyBeforeCodeDoc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["orphan-end:lost"]
		);

		const currencyBeforeCodeAndMathDoc = "Price $5, {lost} and code `$x {fake}` plus $y + {mathFake|red}$";
		assert.deepEqual(
			analyzeDocumentArrows(currencyBeforeCodeAndMathDoc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["orphan-end:lost"]
		);

		const currencyBeforeHtmlCodeDoc = "Price $5, {lost} and <code>$x {fake}</code>";
		assert.deepEqual(
			analyzeDocumentArrows(currencyBeforeHtmlCodeDoc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["orphan-end:lost"]
		);

		const doubleDollarBeforeCodeDoc = "Price $$ {lost} and code `$$ {fake}`";
		assert.deepEqual(
			analyzeDocumentArrows(doubleDollarBeforeCodeDoc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["orphan-end:lost"]
		);

		// Valid display/inline math containing paired backticks still masks trailing arrow text cleanly
		const displayMathWithBackticksDoc = "$$\\text{example `literal`} + {fake|red}$$";
		assert.equal(scanDocumentArrowTokens(displayMathWithBackticksDoc).length, 0);
		assert.equal(analyzeDocumentArrows(displayMathWithBackticksDoc).diagnostics.length, 0);

		const inlineMathWithBackticksDoc = "$\\text{example `literal`} + {fake|red}$";
		assert.equal(scanDocumentArrowTokens(inlineMathWithBackticksDoc).length, 0);
		assert.equal(analyzeDocumentArrows(inlineMathWithBackticksDoc).diagnostics.length, 0);

		// Single-line `$5` never jumps across a multi-line inline code span
		const currencyBeforeMultilineCodeDoc = ["Price $5, {lost} and code `multi", "line $x`"].join("\n");
		assert.deepEqual(
			analyzeDocumentArrows(currencyBeforeMultilineCodeDoc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["orphan-end:lost"]
		);
	});
});

describe("Phase 2 lossless reconnect, branch delete & guided repair (R02 / R03 / R05 / D04 / Refinements A, B, D)", () => {
	test("buildReconnectArrowChanges preserves unknown key=value options, V1 positional options, labels, dual colors, and self-overlapping box resize", () => {
		// 1. Unknown key=value (custom=42) & full attributes preserved byte-for-byte on source move
		const docKV = "{k1|#ef4444, #fca5a5|straight,box|style=dashed|track=2|label=Alarm|custom=42}SourceA{/k1} -> TargetB -> {k1|box|no-arrow|#93c5fd}DestC{/k1}";
		const startSnap = {
			from: docKV.indexOf("{k1|"),
			to: docKV.indexOf("SourceA"),
			raw: "{k1|#ef4444, #fca5a5|straight,box|style=dashed|track=2|label=Alarm|custom=42}"
		};
		const startCloseSnap = {
			from: docKV.indexOf("{/k1}"),
			to: docKV.indexOf("{/k1}") + 5,
			raw: "{/k1}"
		};
		const destFrom = docKV.indexOf("TargetB");
		const destTo = destFrom + 7;
		const resSource = buildReconnectArrowChanges(docKV, {
			arrowId: "k1",
			role: "source",
			relocatedOpen: startSnap,
			relocatedClose: startCloseSnap,
			newFrom: destFrom,
			newTo: destTo
		});
		assert.equal(resSource.ok, true);
		const movedDoc = applyChanges(docKV, resSource.changes);
		assert.equal(
			movedDoc,
			"SourceA -> {k1|#ef4444, #fca5a5|straight,box|style=dashed|track=2|label=Alarm|custom=42}TargetB{/k1} -> {k1|box|no-arrow|#93c5fd}DestC{/k1}"
		);

		// 2. Self-overlapping box resize: expand `{b1|#1e90ff|box}Control{/b1} Relay` -> `"Control Relay"`
		const docResize = "{b1|#1e90ff|box}Control{/b1} Relay leads to {b1|box}Valve{/b1}.";
		const openTag = "{b1|#1e90ff|box}";
		const closeTag = "{/b1}";
		const openFrom = docResize.indexOf(openTag);
		const closeFrom = docResize.indexOf(closeTag);
		const openSnap = { from: openFrom, to: openFrom + openTag.length, raw: openTag };
		const closeSnap = { from: closeFrom, to: closeFrom + closeTag.length, raw: closeTag };
		const resResize = buildReconnectArrowChanges(docResize, {
			arrowId: "b1",
			role: "source",
			relocatedOpen: openSnap,
			relocatedClose: closeSnap,
			newFrom: 0,
			newTo: docResize.indexOf("Relay") + 5
		});
		assert.equal(resResize.ok, true);
		assert.equal(
			applyChanges(docResize, resResize.changes),
			"{b1|#1e90ff|box}Control Relay{/b1} leads to {b1|box}Valve{/b1}."
		);

		// 3. D04: Non-box reconnect rejects collapsed destination & preserves valid move with space hygiene
		const docPoint = "Alpha {p1|#1e90ff|horizontal} middle Gamma end {p1}";
		const pointEnd = {
			from: docPoint.indexOf("{p1}"),
			to: docPoint.indexOf("{p1}") + 4,
			raw: "{p1}"
		};
		const collapsedRes = buildReconnectArrowChanges(docPoint, {
			arrowId: "p1",
			role: "target",
			relocatedOpen: pointEnd,
			relocatedClose: null,
			newFrom: 25,
			newTo: 25
		});
		assert.equal(collapsedRes.ok, false);
		assert.equal(collapsedRes.reason, "empty-destination");

		const validPointMove = buildReconnectArrowChanges(docPoint, {
			arrowId: "p1",
			role: "target",
			relocatedOpen: pointEnd,
			relocatedClose: null,
			newFrom: docPoint.indexOf("Gamma"),
			newTo: docPoint.indexOf("Gamma") + 5
		});
		assert.equal(validPointMove.ok, true);
		const nextPointDoc = applyChanges(docPoint, validPointMove.changes);
		assert.equal(nextPointDoc, "Alpha {p1|#1e90ff|horizontal} middle Gamma {p1} end");
		assert.equal(
			nextPointDoc.slice(validPointMove.relocatedExpectedOffset, validPointMove.relocatedExpectedOffset + 4),
			"{p1}"
		);

		// 4. Leading multi-space non-box reconnect never turns ordinary prose into an indented code block
		const spacedProseDoc = "Source {p1|red}\n\n{p1}     Ordinary prose\n\nGamma";
		const spacedPointFrom = spacedProseDoc.indexOf("{p1}");
		const spacedPointMove = buildReconnectArrowChanges(spacedProseDoc, {
			arrowId: "p1",
			role: "target",
			relocatedOpen: { from: spacedPointFrom, to: spacedPointFrom + 4, raw: "{p1}" },
			relocatedClose: null,
			newFrom: spacedProseDoc.indexOf("Gamma"),
			newTo: spacedProseDoc.indexOf("Gamma") + 5
		});
		assert.equal(spacedPointMove.ok, true);
		const movedSpacedProse = applyChanges(spacedProseDoc, spacedPointMove.changes);
		assert.equal(movedSpacedProse, "Source {p1|red}\n\nOrdinary prose\n\nGamma {p1}");
		assert.equal(analyzeDocumentArrowTokens(movedSpacedProse).blockInfo.excludedRanges.length, 0);
		assert.equal(analyzeDocumentArrows(movedSpacedProse).diagnostics.length, 0);

		const listSpacedDoc = "Source {p1|red}\n\n- {p1}     List prose\n\nGamma";
		const listPointFrom = listSpacedDoc.indexOf("{p1}");
		const listPointMove = buildReconnectArrowChanges(listSpacedDoc, {
			arrowId: "p1",
			role: "target",
			relocatedOpen: { from: listPointFrom, to: listPointFrom + 4, raw: "{p1}" },
			relocatedClose: null,
			newFrom: listSpacedDoc.indexOf("Gamma"),
			newTo: listSpacedDoc.indexOf("Gamma") + 5
		});
		assert.equal(listPointMove.ok, true);
		const movedListProse = applyChanges(listSpacedDoc, listPointMove.changes);
		assert.equal(movedListProse, "Source {p1|red}\n\n- List prose\n\nGamma {p1}");
		assert.equal(analyzeDocumentArrowTokens(movedListProse).blockInfo.excludedRanges.length, 0);

		// Box reconnect that would leave inner 5-space prose as an indented code block fails closed
		const boxIndentedProseDoc = "Source {b1|red|box}S{/b1}\n\n{b1|box}     Ordinary prose{/b1}\n\nGamma";
		const boxOpenFrom = boxIndentedProseDoc.indexOf("{b1|box}");
		const boxCloseFrom = boxIndentedProseDoc.lastIndexOf("{/b1}");
		const boxBlockedMove = buildReconnectArrowChanges(boxIndentedProseDoc, {
			arrowId: "b1",
			role: "target",
			relocatedOpen: { from: boxOpenFrom, to: boxOpenFrom + 8, raw: "{b1|box}" },
			relocatedClose: { from: boxCloseFrom, to: boxCloseFrom + 5, raw: "{/b1}" },
			newFrom: boxIndentedProseDoc.indexOf("Gamma"),
			newTo: boxIndentedProseDoc.indexOf("Gamma") + 5
		});
		assert.equal(boxBlockedMove.ok, false);
		assert.equal(boxBlockedMove.reason, "post-validation-failed");
	});

	test("buildDeleteBranchChanges removes only selected branch when N > 1, removes entire group when N === 1, and rejects stale refs", () => {
		const docMulti = "Src {m1|#1e90ff|box}A{/m1} -> {m1|box}B1{/m1} -> {m1|box}B2{/m1} -> {m1|box}B3{/m1}.";
		const resolved = resolveGroupBranchRefs(docMulti, "m1", "note.md", 0);
		assert.equal(resolved.valid, true);
		assert.equal(resolved.branches.length, 3);

		const delMiddle = buildDeleteBranchChanges(docMulti, resolved.branches[1]);
		assert.equal(delMiddle.ok, true);
		assert.equal(delMiddle.scope, "branch");
		const afterOneDel = applyChanges(docMulti, delMiddle.changes);
		assert.equal(afterOneDel, "Src {m1|#1e90ff|box}A{/m1} -> {m1|box}B1{/m1} -> B2 -> {m1|box}B3{/m1}.");

		// Stale branch ref from old doc must fail closed against edited doc
		const staleCheck = buildDeleteBranchChanges(afterOneDel, resolved.branches[2]);
		assert.equal(staleCheck.ok, false);

		// Last-Branch Rule: N === 1 deletes entire 1-to-1 connection
		const docSingle = "One {s1|#1e90ff} and Two {s1}";
		const resolvedSingle = resolveGroupBranchRefs(docSingle, "s1", "note.md", 0);
		const delLast = buildDeleteBranchChanges(docSingle, resolvedSingle.branches[0]);
		assert.equal(delLast.ok, true);
		assert.equal(delLast.scope, "group");
		assert.equal(applyChanges(docSingle, delLast.changes), "One and Two");
	});

	test("buildGuidedRepairChanges repairs safely, preserves untouched ends on duplicate split, and fails closed on ambiguous nested unclosed boxes", () => {
		const docDup = "S1 {d1|#1e90ff|box}First{/d1}\nS2 {d1|#ef4444|box|label=KeepMe}Second{/d1}\nDest {d1|box}End{/d1}.";
		const diagDup = analyzeDocumentArrows(docDup).diagnostics.find((d) => d.code === "duplicate-start");
		assert.ok(diagDup);

		const splitRes = buildGuidedRepairChanges(docDup, {
			kind: "split-duplicate-start-to-new-id",
			arrowId: "d1",
			token: diagDup.tokens[1]
		});
		assert.equal(splitRes.ok, true);
		assert.equal(splitRes.allocatedNewId, "a1");
		const splitDoc = applyChanges(docDup, splitRes.changes);
		// Existing destination {d1|box}End{/d1} stayed on d1 (zero ownership guessing!)
		assert.ok(splitDoc.includes("{a1|#ef4444|box|label=KeepMe}Second{/a1}"));
		assert.ok(splitDoc.includes("{d1|box}End{/d1}"));

		const strayDoc = "Clean text {/oops} done.";
		const strayDiag = analyzeDocumentArrows(strayDoc).diagnostics[0];
		const strayRes = buildGuidedRepairChanges(strayDoc, {
			kind: "remove-stray-closing",
			arrowId: "oops",
			token: strayDiag.tokens[0]
		});
		assert.equal(strayRes.ok, true);
		assert.equal(applyChanges(strayDoc, strayRes.changes), "Clean text  done.");

		// Ambiguous interleaved same-ID unclosed box in the same block MUST fail closed
		const ambigDoc = "{x1|box}First {x1|box}Second{/x1}.";
		const ambigDiag = analyzeDocumentArrows(ambigDoc).diagnostics.find((d) => d.code === "unclosed-box");
		assert.ok(ambigDiag);
		assert.equal(ambigDiag.ambiguous, true);
		const failClosed = buildGuidedRepairChanges(ambigDoc, {
			kind: "remove-unclosed-box-open",
			arrowId: "x1",
			token: ambigDiag.tokens[0]
		});
		assert.equal(failClosed.ok, false);
		assert.equal(failClosed.reason, "ambiguous-unclosed-box");
	});
});

describe("Phase 2 CM6 isolateHistory.of('full') undo isolation (R07 / Refinement F / Guardrail #5)", () => {
	test("pre-typing + atomic arrow reconnect + post-typing remain 3 distinct single-step undo/redo entries", () => {
		const initial = "Hello {a1|#1e90ff|box}Source{/a1} and Target done.";
		const host = createCM6BackedEditor(initial);

		// 1. User types "!" at start within <500ms (preceding adjacent typing)
		host.editor.cm.dispatch({ changes: { from: 0, to: 0, insert: "!" } });
		const afterPreTyping = host.getDoc();
		assert.equal(afterPreTyping, "!Hello {a1|#1e90ff|box}Source{/a1} and Target done.");

		// 2. Programmatic atomic arrow reconnect with isolateHistory.of("full")
		const endAttachIdx = afterPreTyping.indexOf("Source");
		const built = buildGuidedRepairChanges(afterPreTyping, {
			kind: "attach-missing-target",
			arrowId: "a1",
			targetFrom: afterPreTyping.indexOf("Target"),
			targetTo: afterPreTyping.indexOf("Target") + 6
		});
		assert.equal(built.ok, true);
		assert.equal(applyAtomicTextChanges(host.editor, built.changes), true);
		const afterArrowOp = host.getDoc();
		assert.equal(afterArrowOp, "!Hello {a1|#1e90ff|box}Source{/a1} and {a1|box}Target{/a1} done.");
		assert.ok(endAttachIdx > 0);

		// 3. User types "?" immediately after (<500ms subsequent typing)
		host.editor.cm.dispatch({ changes: { from: afterArrowOp.length, to: afterArrowOp.length, insert: "?" } });
		assert.equal(host.getDoc(), "!Hello {a1|#1e90ff|box}Source{/a1} and {a1|box}Target{/a1} done.?");

		// Undo #1: reverts ONLY "?" (arrow op untouched!)
		assert.equal(host.runUndo(), true);
		assert.equal(host.getDoc(), afterArrowOp);

		// Undo #2: reverts ONLY the arrow op (preceding user typing "!" preserved!)
		assert.equal(host.runUndo(), true);
		assert.equal(host.getDoc(), afterPreTyping);

		// Redo #1: restores ONLY the arrow op
		assert.equal(host.runRedo(), true);
		assert.equal(host.getDoc(), afterArrowOp);
	});
});

// ============================================================================
// B5: Delimiter Arbitration & Scanner Contract (DA-01..DA-10 / V01..V06)
// ============================================================================

describe("B5 Delimiter Arbitration & Scanner Contract (DA-01..DA-10 / V01..V06)", () => {
	const spanOf = (doc, needle, nth = 0) => {
		let idx = -1;
		let pos = 0;
		for (let i = 0; i <= nth; i++) {
			idx = doc.indexOf(needle, pos);
			assert.notEqual(idx, -1, `Expected needle ${JSON.stringify(needle)} in doc`);
			pos = idx + needle.length;
		}
		return { from: idx, to: idx + needle.length };
	};

	const assertSourceIntegrity = (doc) => {
		const info = analyzeDocumentArrowTokens(doc).blockInfo;
		assert.equal(info.masked.length, doc.length, "Masked length must equal raw doc length");
		let prevTo = 0;
		for (const r of info.excludedRanges) {
			assert.ok(r.from >= 0 && r.from < r.to && r.to <= doc.length, `Invalid excluded range [${r.from}, ${r.to})`);
			assert.ok(r.from >= prevTo, `Excluded ranges must be ordered and non-overlapping (${prevTo} > ${r.from})`);
			prevTo = r.to;
		}
		const tokens = scanDocumentArrowTokens(doc);
		for (const t of tokens) {
			assert.equal(doc.slice(t.from, t.to), t.raw, `Token slice mismatch at [${t.from}, ${t.to})`);
		}
		return { info, tokens };
	};

	test("V01: resolves G01 math-vs-backtick grammar conflicts while preserving G03-G07 competing regions", () => {
		// Mandatory G01
		const g01 = "$x_{fake} + \\text{`}$ and `code`";
		const { info: g01Info, tokens: g01Tokens } = assertSourceIntegrity(g01);
		assert.deepEqual(g01Tokens, []);
		assert.deepEqual(analyzeDocumentArrows(g01).diagnostics, []);
		assert.deepEqual(g01Info.excludedRanges, [
			spanOf(g01, "$x_{fake} + \\text{`}$"),
			spanOf(g01, "`code`")
		]);

		// G01 display single-line
		const g01Display = "$$x_{fake} + \\text{`}$$ and `code`";
		const { info: g01DispInfo, tokens: g01DispTokens } = assertSourceIntegrity(g01Display);
		assert.deepEqual(g01DispTokens, []);
		assert.deepEqual(analyzeDocumentArrows(g01Display).diagnostics, []);
		assert.deepEqual(g01DispInfo.excludedRanges, [
			spanOf(g01Display, "$$x_{fake} + \\text{`}$$"),
			spanOf(g01Display, "`code`")
		]);

		// G01 display multi-line
		const g01DisplayMulti = [
			"$$ \\begin{aligned}",
			"- x + \\text{`} + {term} &= 0",
			"\\end{aligned} $$ and `code`"
		].join("\n");
		const { info: g01MultiInfo, tokens: g01MultiTokens } = assertSourceIntegrity(g01DisplayMulti);
		assert.deepEqual(g01MultiTokens, []);
		assert.deepEqual(analyzeDocumentArrows(g01DisplayMulti).diagnostics, []);
		assert.deepEqual(g01MultiInfo.excludedRanges, [
			spanOf(g01DisplayMulti, "$$ \\begin{aligned}\n- x + \\text{`} + {term} &= 0\n\\end{aligned} $$"),
			spanOf(g01DisplayMulti, "`code`")
		]);

		// G01 currency prefix before real math with backtick
		const g01CurrencyPrefix = "Paid $5 for {real}!$x_{fake} + \\text{`}$ and `code`";
		const { info: g01CurInfo, tokens: g01CurTokens } = assertSourceIntegrity(g01CurrencyPrefix);
		assert.deepEqual(g01CurTokens.map((t) => t.raw), ["{real}"]);
		assert.deepEqual(g01CurInfo.excludedRanges, [
			spanOf(g01CurrencyPrefix, "$x_{fake} + \\text{`}$"),
			spanOf(g01CurrencyPrefix, "`code`")
		]);

		// G01 followed by multiple inline code spans
		const g01MultiCode = "$x_{fake} + \\text{`}$ and `code1` and `code2`";
		const { info: g01MultiCodeInfo, tokens: g01MultiCodeTokens } = assertSourceIntegrity(g01MultiCode);
		assert.deepEqual(g01MultiCodeTokens, []);
		assert.deepEqual(g01MultiCodeInfo.excludedRanges, [
			spanOf(g01MultiCode, "$x_{fake} + \\text{`}$"),
			spanOf(g01MultiCode, "`code1`"),
			spanOf(g01MultiCode, "`code2`")
		]);

		// G01 double backtick inside math + double backtick code span
		const g01DoubleTick = "$x_{fake} + \\text{``}$ and ``code``";
		const { info: g01DoubleInfo, tokens: g01DoubleTokens } = assertSourceIntegrity(g01DoubleTick);
		assert.deepEqual(g01DoubleTokens, []);
		assert.deepEqual(g01DoubleInfo.excludedRanges, [
			spanOf(g01DoubleTick, "$x_{fake} + \\text{``}$"),
			spanOf(g01DoubleTick, "``code``")
		]);

		// G01 followed by escaped backticks
		const g01EscapedTick = "$x_{fake} + \\text{`}$ and \\`not code\\`";
		const { info: g01EscInfo, tokens: g01EscTokens } = assertSourceIntegrity(g01EscapedTick);
		assert.deepEqual(g01EscTokens, []);
		assert.deepEqual(g01EscInfo.excludedRanges, [spanOf(g01EscapedTick, "$x_{fake} + \\text{`}$")]);

		// G01 with unmatched backtick on next line
		const g01NextLineUnmatched = "$x_{fake} + \\text{`}$ and `code`\ntrailing unmatched `";
		const { info: g01NextInfo, tokens: g01NextTokens } = assertSourceIntegrity(g01NextLineUnmatched);
		assert.deepEqual(g01NextTokens, []);
		assert.deepEqual(g01NextInfo.excludedRanges, [
			spanOf(g01NextLineUnmatched, "$x_{fake} + \\text{`}$"),
			spanOf(g01NextLineUnmatched, "`code`")
		]);

		// G03 / G03b / G03-next-line-unmatched
		const g03 = "Price $5, {lost} and code `$x {fake}`";
		const g03b = "Price $5, {lost} and code `$x {fake}` and `code2`";
		const g03NextLine = "Price $5, {lost} and code `$x {fake}`\ntrailing unmatched `";
		for (const doc of [g03, g03b, g03NextLine]) {
			const { tokens } = assertSourceIntegrity(doc);
			assert.deepEqual(tokens.map((t) => t.raw), ["{lost}"]);
			assert.deepEqual(
				analyzeDocumentArrows(doc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
				["orphan-end:lost"]
			);
		}

		// G04 & G05 & G05b
		const g04 = "Price $5, {lost} and <code>$x {fake}</code>";
		assert.deepEqual(assertSourceIntegrity(g04).tokens.map((t) => t.raw), ["{lost}"]);
		assert.deepEqual(assertSourceIntegrity(g04).info.excludedRanges, [spanOf(g04, "<code>$x {fake}</code>")]);

		const g05 = "Price $$ {lost} and code `$$ {fake}`";
		assert.deepEqual(assertSourceIntegrity(g05).tokens.map((t) => t.raw), ["{lost}"]);
		assert.deepEqual(assertSourceIntegrity(g05).info.excludedRanges, [spanOf(g05, "`$$ {fake}`")]);

		const g05b = "Price $$ {lost} and code `$$ {fake}` and `more`";
		const g05bRes = assertSourceIntegrity(g05b);
		assert.deepEqual(g05bRes.tokens.map((t) => t.raw), ["{lost}"]);
		assert.deepEqual(g05bRes.info.excludedRanges, [spanOf(g05b, "`$$ {fake}`"), spanOf(g05b, "`more`")]);

		// G06 & G07
		const g06 = "$$\\text{example `literal`} + {fake|red}$$";
		assert.deepEqual(assertSourceIntegrity(g06).info.excludedRanges, [{ from: 0, to: g06.length }]);
		const g07 = "$\\text{example `literal`} + {fake|red}$";
		assert.deepEqual(assertSourceIntegrity(g07).info.excludedRanges, [{ from: 0, to: g07.length }]);
	});

	test("V02: preserves unmatched/incomplete Math, Code, and HTML recovery behavior", () => {
		const cases = [
			{
				doc: "$$\n- {real|red}",
				expectedRaw: [],
				expectedDiags: []
			},
			{
				doc: "$$\n\n- {real|red}",
				expectedRaw: [],
				expectedDiags: []
			},
			{
				doc: "Price $$\n- List {real|red}\nOther $$",
				expectedRaw: ["{real|red}"],
				expectedDiags: ["unpaired-start:real"]
			},
			{
				doc: "Price $$\n\n~~~text\n$$\n{fake}\n~~~\n\n{real|#22c55e}",
				expectedRaw: ["{real|#22c55e}"],
				expectedDiags: ["unpaired-start:real"]
			},
			{
				doc: "$$\n\n~~~text\n$$\n{fake}\n~~~\n\n{real|#22c55e}",
				expectedRaw: ["{fake}"],
				expectedDiags: ["orphan-end:fake"]
			},
			{
				doc: "$$\n\n{lost}\n\nBefore $$x$$ after",
				expectedRaw: [],
				expectedDiags: []
			},
			{
				doc: "$$\n{fake|red}\n```\n$$",
				expectedRaw: [],
				expectedDiags: []
			},
			{
				doc: "$$\n\\text{`} + {fake|red}\n$$",
				expectedRaw: [],
				expectedDiags: []
			},
			{
				doc: "Example <code>unclosed\n\n{real|#22c55e}",
				expectedRaw: ["{real|#22c55e}"],
				expectedDiags: ["unpaired-start:real"]
			}
		];

		for (const c of cases) {
			const { tokens } = assertSourceIntegrity(c.doc);
			assert.deepEqual(tokens.map((t) => t.raw), c.expectedRaw);
			assert.deepEqual(
				analyzeDocumentArrows(c.doc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
				c.expectedDiags
			);
		}
	});

	test("V03: preserves approved legacy policies SPEC-01, SPEC-02, and H08", () => {
		const spec01 = "$500 and $200$";
		const s1 = assertSourceIntegrity(spec01);
		assert.deepEqual(s1.tokens, []);
		assert.deepEqual(s1.info.excludedRanges, [spanOf(spec01, "$200$")]);

		const spec02 = "<div>{real}</div>";
		const s2 = assertSourceIntegrity(spec02);
		assert.deepEqual(s2.info.excludedRanges, []);
		assert.deepEqual(s2.tokens.map((t) => ({ from: t.from, to: t.to, raw: t.raw })), [
			{ ...spanOf(spec02, "{real}"), raw: "{real}" }
		]);

		const h08 = '<script>const s = "<script>{fakeJs|red}";</script>{realAfterScript|#22c55e}';
		const s3 = assertSourceIntegrity(h08);
		assert.deepEqual(s3.info.excludedRanges, [
			spanOf(h08, '<script>const s = "<script>{fakeJs|red}";</script>')
		]);
		assert.deepEqual(s3.tokens.map((t) => ({ from: t.from, to: t.to, raw: t.raw })), [
			{ ...spanOf(h08, "{realAfterScript|#22c55e}"), raw: "{realAfterScript|#22c55e}" }
		]);
	});

	test("V04: preserves UTF-16 offsets, masked length, and non-overlapping excluded ranges across Thai/Emoji/LF/CRLF/CR", () => {
		const docs = [
			"สวัสดี 🚀 {real}\nทดสอบ 👨‍👩‍👧‍👦 $x_{fake} + \\text{`}$ and `โค้ด {c}`",
			"สวัสดี 🚀 {real}\r\nทดสอบ 👨‍👩‍👧‍👦 $x_{fake} + \\text{`}$ and `โค้ด {c}`",
			"สวัสดี 🚀 {real}\rทดสอบ 👨‍👩‍👧‍👦 $x_{fake} + \\text{`}$ and `โค้ด {c}`"
		];
		for (const doc of docs) {
			const { info, tokens } = assertSourceIntegrity(doc);
			assert.deepEqual(tokens.map((t) => ({ from: t.from, to: t.to, raw: t.raw })), [
				{ ...spanOf(doc, "{real}"), raw: "{real}" }
			]);
			assert.deepEqual(info.excludedRanges, [
				spanOf(doc, "$x_{fake} + \\text{`}$"),
				spanOf(doc, "`โค้ด {c}`")
			]);
		}
	});

	test("V05: directly verifies blockIdByLine and pairBoxTokensWithinBlocks on intra-block vs cross-block boxes", () => {
		const intraCases = [
			"Soft newline {s1|#1e90ff|box}Line one\nLine two{/s1} end -> {s1}.",
			"Hard two-space {h1|#1e90ff|box}First  \nSecond{/h1} end -> {h1}.",
			"Hard backslash {b1|#1e90ff|box}First\\\nSecond{/b1} end -> {b1}.",
			"- List item {l1|#1e90ff|box}line one\n  continued line{/l1} -> {l1}.",
			"> Quote {q1|#1e90ff|box}quote line one\n> quote line two{/q1} -> {q1}."
		];
		for (const doc of intraCases) {
			const { info, tokens } = assertSourceIntegrity(doc);
			const openTok = tokens[0];
			const closeTok = tokens[1];
			assert.equal(
				getBlockIdAtOffset(doc, openTok.from, info),
				getBlockIdAtOffset(doc, closeTok.from, info),
				`Expected matching blockId for intra-block box:\n${doc}`
			);
			const pairing = pairBoxTokensWithinBlocks(tokens, doc, info);
			assert.equal(pairing.pairs.size, 1);
			assert.equal(pairing.unclosedOpens.length, 0);
			assert.equal(pairing.strayClosings.length, 0);
		}

		const crossCases = [
			"Para 1 {x1|#1e90ff|box}unclosed\n\nPara 2 {x1|box}text{/x1}",
			"Para 1 {x1|#1e90ff|box}unclosed\n# Heading\nNext {x1|box}ok{/x1}",
			"- Item 1 {x1|#1e90ff|box}unclosed\n- Item 2 {/x1}",
			"> Outer {x1|#1e90ff|box}unclosed\n> > Inner nested {/x1}",
			"Before {x1|#1e90ff|box}unclosed\n---\nAfter {/x1}",
			"Before {x1|#1e90ff|box}unclosed\n\n```ts\nconst ignored = '{/x1}';\n```\nAfter {/x1}"
		];
		for (const doc of crossCases) {
			const { info, tokens } = assertSourceIntegrity(doc);
			const openTok = tokens.find((t) => t.data.isBox && t.data.isStart);
			const closeTok = tokens.find((t) => t.data.isBoxClosing);
			assert.ok(openTok && closeTok);
			assert.notEqual(
				getBlockIdAtOffset(doc, openTok.from, info),
				getBlockIdAtOffset(doc, closeTok.from, info),
				`Expected distinct blockId across boundary:\n${doc}`
			);
			const pairing = pairBoxTokensWithinBlocks(tokens, doc, info);
			assert.equal(pairing.unclosedOpens.length, 1);
		}
	});

	test("V06: validates Connect/Reconnect mutation safety on excluded, boundary-overlapping, and eligible spans", () => {
		const g01 = "$x_{fake} + \\text{`}$ and `code`\n\nEligibleTarget";
		const mathSpan = spanOf(g01, "$x_{fake} + \\text{`}$");
		const codeSpan = spanOf(g01, "`code`");
		const overlapSpan = { from: mathSpan.to - 2, to: codeSpan.from }; // overlaps math boundary into prose
		const eligibleSpan = spanOf(g01, "and");
		const targetSpan = spanOf(g01, "EligibleTarget");

		for (const bad of [mathSpan, codeSpan, overlapSpan]) {
			const v = validateConnectRange(g01, bad, { isBox: false });
			assert.equal(v.ok, false);
			assert.equal(v.reason, "excluded-context");

			const built = buildConnectArrowChanges(g01, {
				source: bad,
				target: targetSpan,
				style: { color: "#1e90ff", arrowType: "margin" }
			});
			assert.equal(built.ok, false);
			assert.equal(built.reason, "excluded-context");
			assert.equal(built.changes, undefined);
		}

		// Eligible prose between math and code succeeds
		assert.equal(validateConnectRange(g01, eligibleSpan, { isBox: false }).ok, true);
		const goodConnect = buildConnectArrowChanges(g01, {
			source: eligibleSpan,
			target: targetSpan,
			style: { color: "#1e90ff", arrowType: "margin" }
		});
		assert.equal(goodConnect.ok, true);
		const connectedDoc = applyChanges(g01, goodConnect.changes);
		assert.ok(connectedDoc.includes("EligibleTarget"));
		assert.equal(scanDocumentArrowTokens(connectedDoc).length, 2);

		// Reconnect validation on G01 document
		const recDoc = "Src {r1|#1e90ff} and {r1} Dst\n$x_{fake} + \\text{`}$ and `code` and FreeWord";
		const endFrom = recDoc.indexOf("{r1}");
		const fakeSpan = spanOf(recDoc, "fake");
		const badReconnect = buildReconnectArrowChanges(recDoc, {
			arrowId: "r1",
			role: "target",
			relocatedOpen: { from: endFrom, to: endFrom + 4, raw: "{r1}" },
			relocatedClose: null,
			newFrom: fakeSpan.from,
			newTo: fakeSpan.to
		});
		assert.equal(badReconnect.ok, false);
		assert.equal(badReconnect.reason, "excluded-context");
		assert.equal(badReconnect.changes, undefined);

		const startFrom = recDoc.indexOf("{r1|#1e90ff}");
		const badOverlapReconnect = validateReconnectRange(
			recDoc,
			recDoc.indexOf("\\text{`}$") + 7,
			recDoc.indexOf("`code`") + 2,
			[{ from: endFrom, to: endFrom + 4, raw: "{r1}" }],
			[{ from: startFrom, to: startFrom + 12, raw: "{r1|#1e90ff}" }],
			false
		);
		assert.equal(badOverlapReconnect.ok, false);
		assert.equal(badOverlapReconnect.reason, "excluded-context");

		const freeSpan = spanOf(recDoc, "FreeWord");
		const goodReconnect = buildReconnectArrowChanges(recDoc, {
			arrowId: "r1",
			role: "target",
			relocatedOpen: { from: endFrom, to: endFrom + 4, raw: "{r1}" },
			relocatedClose: null,
			newFrom: freeSpan.from,
			newTo: freeSpan.to
		});
		assert.equal(goodReconnect.ok, true);
		const afterRec = applyChanges(recDoc, goodReconnect.changes);
		assert.equal(analyzeDocumentArrows(afterRec).diagnostics.length, 0);
	});
});

// ============================================================================
// B5-R1: Contextual Ownership & Metamorphic Contract (F01..F04 / MT01..MT06)
// ============================================================================

describe("B5-R1 Contextual Ownership & Metamorphic Contract (F01..F04 / MT01..MT06)", () => {
	const spanOf = (doc, needle, nth = 0) => {
		let idx = -1;
		let pos = 0;
		for (let i = 0; i <= nth; i++) {
			idx = doc.indexOf(needle, pos);
			assert.notEqual(idx, -1, `Expected needle ${JSON.stringify(needle)} in doc`);
			pos = idx + needle.length;
		}
		return { from: idx, to: idx + needle.length };
	};

	const assertExactContract = (doc, expectedExcl, expectedToks, expectedDiags = []) => {
		const info = analyzeDocumentArrowTokens(doc).blockInfo;
		assert.equal(info.masked.length, doc.length);
		assert.deepEqual(info.excludedRanges, expectedExcl);
		const tokens = scanDocumentArrowTokens(doc);
		assert.deepEqual(
			tokens.map((t) => ({ from: t.from, to: t.to, raw: t.raw })),
			expectedToks
		);
		for (const t of tokens) {
			assert.equal(doc.slice(t.from, t.to), t.raw);
		}
		assert.deepEqual(
			analyzeDocumentArrows(doc).diagnostics.map((d) => `${d.code}:${d.arrowId}`).sort(),
			[...expectedDiags].sort()
		);
	};

	test("F01-F04: resolves all confirmed B5-R1 cross-region and trailing-backtick defects", () => {
		// F01: Independent math regions with literal backticks
		const f01 = "$x_{fake1} + \\text{`}$ and $y_{fake2} + \\text{`}$";
		assertExactContract(f01, [
			spanOf(f01, "$x_{fake1} + \\text{`}$"),
			spanOf(f01, "$y_{fake2} + \\text{`}$")
		], []);

		const f01Display = "$$x_{fake1} + \\text{`}$$ and $$y_{fake2} + \\text{`}$$";
		assertExactContract(f01Display, [
			spanOf(f01Display, "$$x_{fake1} + \\text{`}$$"),
			spanOf(f01Display, "$$y_{fake2} + \\text{`}$$")
		], []);

		// F02: Unrelated trailing backtick cannot alter earlier math/code ownership
		const f02 = "$x_{fake} + \\text{`}$ and `code` tail `";
		assertExactContract(f02, [
			spanOf(f02, "$x_{fake} + \\text{`}$"),
			spanOf(f02, "`code`")
		], []);

		const f02Display = "$$x_{fake} + \\text{`}$$ and `code` tail `";
		assertExactContract(f02Display, [
			spanOf(f02Display, "$$x_{fake} + \\text{`}$$"),
			spanOf(f02Display, "`code`")
		], []);

		// F03: Currency single-$ and mid-line $$ with trailing unmatched backtick
		const f03Single = "Price $5, {lost} and code `$x {fake}` tail `";
		assertExactContract(
			f03Single,
			[spanOf(f03Single, "`$x {fake}`")],
			[{ ...spanOf(f03Single, "{lost}"), raw: "{lost}" }],
			["orphan-end:lost"]
		);

		const f03Double = "Price $$ {lost} and code `$$ {fake}` tail `";
		assertExactContract(
			f03Double,
			[spanOf(f03Double, "`$$ {fake}`")],
			[{ ...spanOf(f03Double, "{lost}"), raw: "{lost}" }],
			["orphan-end:lost"]
		);

		// F04: Math with literal backtick followed by valid multiline code span
		const f04 = "$x_{fake} + \\text{`}$ and `code\ncontinued`";
		assertExactContract(f04, [
			spanOf(f04, "$x_{fake} + \\text{`}$"),
			spanOf(f04, "`code\ncontinued`")
		], []);
	});

	test("MT01-MT06: deterministic metamorphic stability, prefix/suffix invariance, delimiter lengths, containers, and mutation safety", () => {
		// MT01: Independent Region Composition
		const mt01 = "$x_{fake1} + \\text{`}$ {ok|#1e90ff} $y_{fake2} + \\text{`}$ `code {cfake}` <code>{hfake}</code> $$z_{fake3} + \\text{`}$$ {ok}";
		assertExactContract(
			mt01,
			[
				spanOf(mt01, "$x_{fake1} + \\text{`}$"),
				spanOf(mt01, "$y_{fake2} + \\text{`}$"),
				spanOf(mt01, "`code {cfake}`"),
				spanOf(mt01, "<code>{hfake}</code>"),
				spanOf(mt01, "$$z_{fake3} + \\text{`}$$")
			],
			[
				{ ...spanOf(mt01, "{ok|#1e90ff}"), raw: "{ok|#1e90ff}" },
				{ ...spanOf(mt01, "{ok}"), raw: "{ok}" }
			],
			[]
		);

		// MT02: Unrelated Suffix Stability
		const baseDoc = "$x_{fake} + \\text{`}$ and `code`";
		const baseExcl = [spanOf(baseDoc, "$x_{fake} + \\text{`}$"), spanOf(baseDoc, "`code`")];
		for (const suffix of [" tail `", " tail ``", " tail $", " tail $$", " tail <code>", " end prose"]) {
			assertExactContract(baseDoc + suffix, baseExcl, []);
		}

		// MT03: Independent Prefix Stability (exact offset shift)
		const prefix = "Cost $500 and $200. สวัสดี 🚀 ";
		const shifted = prefix + "$x_{fake1} + \\text{`}$ and $y_{fake2} + \\text{`}$";
		const shift = prefix.length;
		assertExactContract(
			shifted,
			[
				{ from: shift, to: shift + "$x_{fake1} + \\text{`}$".length },
				{
					from: shifted.indexOf("$y_{fake2}"),
					to: shifted.indexOf("$y_{fake2}") + "$y_{fake2} + \\text{`}$".length
				}
			],
			[]
		);

		// MT04: Delimiter-Length Variations (1, 2, 3 backticks & escaped backticks)
		for (const ticks of ["`", "``", "```"]) {
			const docSingle = `$x_{fake} + \\text{${ticks}}$ and ${ticks}code${ticks} tail ${ticks}`;
			assertExactContract(
				docSingle,
				[spanOf(docSingle, `$x_{fake} + \\text{${ticks}}$`), spanOf(docSingle, `${ticks}code${ticks}`)],
				[]
			);
			const docDouble = `$$x_{fake} + \\text{${ticks}}$$ and ${ticks}code${ticks} tail ${ticks}`;
			assertExactContract(
				docDouble,
				[spanOf(docDouble, `$$x_{fake} + \\text{${ticks}}$$`), spanOf(docDouble, `${ticks}code${ticks}`)],
				[]
			);
		}

		// MT05: Line Endings (LF/CRLF/CR) & Containers (blockquote/list)
		for (const eol of ["\n", "\r\n", "\r"]) {
			const ml = `$x_{fake} + \\text{\`}$ and \`code${eol}continued\`${eol}After {ok}`;
			assertExactContract(
				ml,
				[spanOf(ml, "$x_{fake} + \\text{`}$"), spanOf(ml, `\`code${eol}continued\``)],
				[{ ...spanOf(ml, "{ok}"), raw: "{ok}" }],
				["orphan-end:ok"]
			);
		}
		const bq = "> $x_{fake} + \\text{`}$ and `code` tail `\n> Next {ok}";
		assertExactContract(
			bq,
			[spanOf(bq, "$x_{fake} + \\text{`}$"), spanOf(bq, "`code`")],
			[{ ...spanOf(bq, "{ok}"), raw: "{ok}" }],
			["orphan-end:ok"]
		);

		// MT06: Rejected Candidate Recovery (non-currency $a before `$x {fake}` + tail `)
		const mt06 = "Price $a, {lost} and code `$x {fake}` tail `";
		assertExactContract(
			mt06,
			[spanOf(mt06, "`$x {fake}`")],
			[{ ...spanOf(mt06, "{lost}"), raw: "{lost}" }],
			["orphan-end:lost"]
		);

		// V06 Mutation Safety on F01/F02/F04
		const mutDoc = "$x_{fake} + \\text{`}$ and `code\ncontinued` tail `\n\nTarget";
		assert.equal(validateConnectRange(mutDoc, spanOf(mutDoc, "fake"), { isBox: false }).reason, "excluded-context");
		assert.equal(validateConnectRange(mutDoc, spanOf(mutDoc, "continued"), { isBox: false }).reason, "excluded-context");
		assert.equal(validateConnectRange(mutDoc, spanOf(mutDoc, "and"), { isBox: false }).ok, true);
		assert.equal(validateConnectRange(mutDoc, spanOf(mutDoc, "tail"), { isBox: false }).ok, true);
		const goodConn = buildConnectArrowChanges(mutDoc, {
			source: spanOf(mutDoc, "and"),
			target: spanOf(mutDoc, "Target"),
			style: { color: "#1e90ff", arrowType: "margin" }
		});
		assert.equal(goodConn.ok, true);
	});
});

describe("TC-03 Priority 1 — M16 Guided Repair Complete 10-Variant Matrix", () => {
	test("TC03-M16-GUIDED-REPAIR-ALL: exercises all 10 GuidedRepairAction kinds across valid, stale, uncertain, incomplete, collision, and ambiguous states", () => {
		const snapToken = (tok) => ({ from: tok.from, to: tok.to, raw: tok.raw });
		const spanOf = (text, needle) => {
			const from = text.indexOf(needle);
			assert.ok(from >= 0, `Missing needle: ${needle}`);
			return { from, to: from + needle.length };
		};

		// 1. remove-stray-closing
		{
			const doc = "Safe {safe1|#22c55e}A {safe1}B. Stray {/sc1} end.";
			const snap = analyzeDocumentSnapshot(doc);
			const tok = snap.tokens.find((t) => t.raw === "{/sc1}");
			const okRes = buildGuidedRepairChanges(doc, { kind: "remove-stray-closing", arrowId: "sc1", token: snapToken(tok) }, snap);
			assert.equal(okRes.ok, true);
			assert.equal(okRes.requiresConfirmation, false);
			assert.equal(applyChanges(doc, okRes.changes), "Safe {safe1|#22c55e}A {safe1}B. Stray  end.");
			assert.equal(buildGuidedRepairChanges(doc, { kind: "remove-stray-closing", arrowId: "sc1", token: { ...snapToken(tok), from: tok.from + 1 } }, snap).reason, "stale-diagnostic");
			assert.equal(buildGuidedRepairChanges(doc, { kind: "remove-stray-closing", arrowId: "sc1", token: snapToken(tok) }, { ...snap, inventoryComplete: false }).reason, "stale-diagnostic");
			assert.equal(buildGuidedRepairChanges(doc, { kind: "remove-stray-closing", arrowId: "sc1", token: snapToken(tok) }, { ...snap, uncertainArrowIds: new Set(["sc1"]) }).reason, "stale-diagnostic");
		}

		// 2. remove-orphan-end (non-box + box)
		{
			const doc = "One {oe1} and {oe2|box}Boxed{/oe2} end.";
			const snap = analyzeDocumentSnapshot(doc);
			const t1 = snap.tokens.find((t) => t.raw === "{oe1}");
			const t2 = snap.tokens.find((t) => t.raw === "{oe2|box}");
			const r1 = buildGuidedRepairChanges(doc, { kind: "remove-orphan-end", arrowId: "oe1", token: snapToken(t1) }, snap);
			assert.equal(r1.ok, true);
			assert.equal(applyChanges(doc, r1.changes), "One and {oe2|box}Boxed{/oe2} end.");
			const r2 = buildGuidedRepairChanges(doc, { kind: "remove-orphan-end", arrowId: "oe2", token: snapToken(t2) }, snap);
			assert.equal(r2.ok, true);
			assert.equal(applyChanges(doc, r2.changes), "One {oe1} and Boxed end.");
			assert.equal(buildGuidedRepairChanges(doc, { kind: "remove-orphan-end", arrowId: "oe1", token: { ...snapToken(t1), raw: "{other}" } }, snap).reason, "stale-diagnostic");
		}

		// 3. remove-all-orphans — valid, stale, AND explicit precomputedSnapshot honoring check
		{
			const doc = "First {oa1} mid {oa1} end. {safe|#22c55e}S {safe}E";
			const snap = analyzeDocumentSnapshot(doc);
			const rAll = buildGuidedRepairChanges(doc, { kind: "remove-all-orphans", arrowId: "oa1" }, snap);
			assert.equal(rAll.ok, true);
			assert.equal(rAll.requiresConfirmation, true);
			assert.equal(applyChanges(doc, rAll.changes), "First mid end. {safe|#22c55e}S {safe}E");
			assert.equal(buildGuidedRepairChanges(doc, { kind: "remove-all-orphans", arrowId: "missing" }, snap).reason, "stale-diagnostic");

			// Explicit test from CP-B contract: verify whether remove-all-orphans forwards precomputedSnapshot
			// Construct a synthetic valid snapshot on a 1-{oa1} doc with 1 extra synthetic "oa1" token ("mid"):
			// If remove-all-orphans forwards precomputedSnapshot, changes.length === 2 (and postSnap sees 0 "oa1");
			// if it omits it and re-scans doc, changes.length === 1.
			const singleDoc = "First {oa1} keep mid {safe|#22c55e}S {safe}E";
			const singleSnap = analyzeDocumentSnapshot(singleDoc);
			const singleTok = singleSnap.tokens.find((t) => t.data.identifier === "oa1");
			const midFrom = singleDoc.indexOf("mid");
			const extraTok = { ...singleTok, from: midFrom, to: midFrom + 3, raw: "mid" };
			const controlledSnap = { ...singleSnap, tokens: [...singleSnap.tokens, extraTok] };
			const rControlled = buildGuidedRepairChanges(singleDoc, { kind: "remove-all-orphans", arrowId: "oa1" }, controlledSnap);
			assert.equal(rControlled.ok, true);
			assert.equal(rControlled.changes.length, 2, "CP-B check: remove-all-orphans must forward precomputedSnapshot instead of running redundant full analysis");
		}

		// 4. delete-unpaired-start (non-box + box)
		{
			const doc = "Start {up1|#1e90ff} here and {up2|#ef4444|box}Keep{/up2} end.";
			const snap = analyzeDocumentSnapshot(doc);
			const t1 = snap.tokens.find((t) => t.raw === "{up1|#1e90ff}");
			const t2 = snap.tokens.find((t) => t.raw === "{up2|#ef4444|box}");
			const r1 = buildGuidedRepairChanges(doc, { kind: "delete-unpaired-start", arrowId: "up1", token: snapToken(t1) }, snap);
			assert.equal(r1.ok, true);
			assert.equal(r1.requiresConfirmation, true);
			assert.equal(applyChanges(doc, r1.changes), "Start here and {up2|#ef4444|box}Keep{/up2} end.");
			const r2 = buildGuidedRepairChanges(doc, { kind: "delete-unpaired-start", arrowId: "up2", token: snapToken(t2) }, snap);
			assert.equal(r2.ok, true);
			assert.equal(applyChanges(doc, r2.changes), "Start {up1|#1e90ff} here and Keep end.");
			assert.equal(buildGuidedRepairChanges(doc, { kind: "delete-unpaired-start", arrowId: "up1", token: { ...snapToken(t1), from: 99 } }, snap).reason, "stale-diagnostic");
		}

		// 5. convert-duplicate-start-to-end (valid + ambiguous-unclosed-box rejection)
		{
			const doc = "{d1|#1e90ff|box}A{/d1} and {d1|#ef4444|box}B{/d1} -> {d1|box}E{/d1}";
			const snap = analyzeDocumentSnapshot(doc);
			const secondStart = snap.tokens.filter((t) => t.data.identifier === "d1" && t.data.isStart)[1];
			const rConv = buildGuidedRepairChanges(doc, { kind: "convert-duplicate-start-to-end", arrowId: "d1", token: snapToken(secondStart) }, snap);
			assert.equal(rConv.ok, true);
			assert.equal(rConv.requiresConfirmation, true);
			assert.equal(applyChanges(doc, rConv.changes), "{d1|#1e90ff|box}A{/d1} and {d1|box}B{/d1} -> {d1|box}E{/d1}");

			const ambDoc = "{d2|#1e90ff|box}A {d2|#ef4444|box}B{/d2} -> {d2|box}E{/d2}";
			const ambSnap = analyzeDocumentSnapshot(ambDoc);
			const ambStart = ambSnap.tokens.find((t) => t.raw === "{d2|#1e90ff|box}");
			const rAmbig = buildGuidedRepairChanges(ambDoc, { kind: "convert-duplicate-start-to-end", arrowId: "d2", token: snapToken(ambStart) }, ambSnap);
			assert.equal(rAmbig.ok, false);
			assert.equal(rAmbig.reason, "ambiguous-unclosed-box");
		}

		// 6. split-duplicate-start-to-new-id (valid + ambiguous-unclosed-box + incomplete inventory)
		{
			const doc = "{sp1|#1e90ff|box}A{/sp1} {sp1|#22c55e|box}B{/sp1} -> {sp1|box}E{/sp1}";
			const snap = analyzeDocumentSnapshot(doc);
			const secondStart = snap.tokens.filter((t) => t.data.identifier === "sp1" && t.data.isStart)[1];
			const rSplit = buildGuidedRepairChanges(doc, { kind: "split-duplicate-start-to-new-id", arrowId: "sp1", token: snapToken(secondStart) }, snap);
			assert.equal(rSplit.ok, true);
			assert.equal(rSplit.requiresConfirmation, true);
			assert.equal(rSplit.allocatedNewId, "a1");
			assert.equal(applyChanges(doc, rSplit.changes), "{sp1|#1e90ff|box}A{/sp1} {a1|#22c55e|box}B{/a1} -> {sp1|box}E{/sp1}");
			const rInc = buildGuidedRepairChanges(doc, { kind: "split-duplicate-start-to-new-id", arrowId: "sp1", token: snapToken(secondStart) }, { ...snap, inventoryComplete: false });
			assert.equal(rInc.ok, false);
		}

		// 7. remove-unclosed-box-open (valid + stale + ambiguous interleaved reject)
		{
			const doc = "Keep {ub1|#1e90ff|box}prose intact.";
			const snap = analyzeDocumentSnapshot(doc);
			const tok = snap.tokens[0];
			const rUb = buildGuidedRepairChanges(doc, { kind: "remove-unclosed-box-open", arrowId: "ub1", token: snapToken(tok) }, snap);
			assert.equal(rUb.ok, true);
			assert.equal(rUb.requiresConfirmation, true);
			assert.equal(applyChanges(doc, rUb.changes), "Keep prose intact.");
			const ambDoc = "{ub2|#1e90ff|box}A {ub2|box}B{/ub2}";
			const ambSnap = analyzeDocumentSnapshot(ambDoc);
			const ambTok = ambSnap.tokens[0];
			const rAmb = buildGuidedRepairChanges(ambDoc, { kind: "remove-unclosed-box-open", arrowId: "ub2", token: snapToken(ambTok) }, ambSnap);
			assert.equal(rAmb.ok, false);
			assert.equal(rAmb.reason, "ambiguous-unclosed-box");
		}

		// 8. attach-missing-target (valid + excluded/collision target reject + stale)
		{
			const doc = "{mt1|#1e90ff|box}Source{/mt1} and Target and `excluded`";
			const snap = analyzeDocumentSnapshot(doc);
			const targSpan = spanOf(doc, "Target");
			const exclSpan = spanOf(doc, "excluded");
			const rAtt = buildGuidedRepairChanges(doc, { kind: "attach-missing-target", arrowId: "mt1", targetFrom: targSpan.from, targetTo: targSpan.to }, snap);
			assert.equal(rAtt.ok, true);
			assert.equal(applyChanges(doc, rAtt.changes), "{mt1|#1e90ff|box}Source{/mt1} and {mt1|box}Target{/mt1} and `excluded`");
			const rExcl = buildGuidedRepairChanges(doc, { kind: "attach-missing-target", arrowId: "mt1", targetFrom: exclSpan.from, targetTo: exclSpan.to }, snap);
			assert.equal(rExcl.ok, false);
			assert.equal(rExcl.reason, "excluded-context");
			assert.equal(buildGuidedRepairChanges(doc, { kind: "attach-missing-target", arrowId: "unknown", targetFrom: targSpan.from, targetTo: targSpan.to }, snap).reason, "stale-diagnostic");
		}

		// 9. attach-missing-source (single + multi-end requiresConfirmation + excluded target reject)
		{
			const doc = "SrcText and {ms1}E1 and {ms1}E2 and `code`";
			const snap = analyzeDocumentSnapshot(doc);
			const srcSpan = spanOf(doc, "SrcText");
			const codeSpan = spanOf(doc, "code");
			const rSrc = buildGuidedRepairChanges(doc, {
				kind: "attach-missing-source",
				arrowId: "ms1",
				targetFrom: srcSpan.from,
				targetTo: srcSpan.to,
				style: { color: "#1e90ff", arrowType: "straight,box", lineStyle: "solid" }
			}, snap);
			assert.equal(rSrc.ok, true);
			assert.equal(rSrc.requiresConfirmation, true);
			assert.equal(applyChanges(doc, rSrc.changes), "{ms1|#1e90ff|straight,box}SrcText{/ms1} and {ms1}E1 and {ms1}E2 and `code`");
			const rCode = buildGuidedRepairChanges(doc, {
				kind: "attach-missing-source",
				arrowId: "ms1",
				targetFrom: codeSpan.from,
				targetTo: codeSpan.to,
				style: { color: "#1e90ff", arrowType: "margin", lineStyle: "solid" }
			}, snap);
			assert.equal(rCode.ok, false);
			assert.equal(rCode.reason, "excluded-context");
		}

		// 10. reselect-unclosed-box (valid + excluded/cross-block reject + stale)
		{
			const doc = "{rb1|#1e90ff|box}WrapMe please and `code`\n\nNext";
			const snap = analyzeDocumentSnapshot(doc);
			const tok = snap.tokens[0];
			const goodSpan = { from: tok.to, to: doc.indexOf("please") + 6 };
			const rResel = buildGuidedRepairChanges(doc, { kind: "reselect-unclosed-box", arrowId: "rb1", token: snapToken(tok), targetFrom: goodSpan.from, targetTo: goodSpan.to }, snap);
			assert.equal(rResel.ok, true);
			assert.equal(applyChanges(doc, rResel.changes), "{rb1|#1e90ff|box}WrapMe please{/rb1} and `code`\n\nNext");
			const exclSpan = spanOf(doc, "code");
			assert.equal(buildGuidedRepairChanges(doc, { kind: "reselect-unclosed-box", arrowId: "rb1", token: snapToken(tok), targetFrom: exclSpan.from, targetTo: exclSpan.to }, snap).reason, "excluded-context");
			const crossSpan = { from: tok.to, to: doc.length };
			assert.equal(buildGuidedRepairChanges(doc, { kind: "reselect-unclosed-box", arrowId: "rb1", token: snapToken(tok), targetFrom: crossSpan.from, targetTo: crossSpan.to }, snap).ok, false);
		}
	});
});

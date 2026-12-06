import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EditorState } from "@codemirror/state";
import { history, undo, redo, undoDepth, redoDepth } from "@codemirror/commands";
import { loadTsModule } from "./helpers/loadTsModule.mjs";

const {
	allocateNextArrowId,
	buildConnectArrowChanges,
	isRangeInExcludedMarkdown,
	scanDocumentArrowTokens,
	validateConnectRange
} = await loadTsModule("src/arrowDocumentOps.ts");

const {
	ConnectionController,
	ConnectionStateMachine,
	buildPresetsSignature,
	commitWithLiveSelection,
	computeMobileDockBottomOffset,
	evaluateMarginBoxRecommendation,
	executeConnectCommit,
	formatConnectDiagnostics,
	presetToConnectStyle,
	resolveDefaultConnectStyle,
	shouldShowIdleToolbar
} = await loadTsModule("src/connectionController.ts");

const { collectArrowIdentifierPosData, pairBoxDecorationsInDocumentOrder } =
	await loadTsModule("src/arrowsViewPlugin.ts");

const { parseDocArrowMeta } = await loadTsModule("src/readingViewArrows.ts");
const { DEFAULT_PRESETS, DEFAULT_SETTINGS, normalizeLoadedSettings } =
	await loadTsModule("src/settings.ts");

function createCmEditorHarness(initialDoc) {
	let cmState = EditorState.create({
		doc: initialDoc,
		extensions: [history()]
	});

	const cmView = {
		get state() {
			return cmState;
		},
		dispatch(specOrTr) {
			if (
				specOrTr &&
				typeof specOrTr === "object" &&
				"startState" in specOrTr &&
				"newDoc" in specOrTr
			) {
				cmState = specOrTr.state;
			} else {
				const tr = cmState.update(specOrTr);
				cmState = tr.state;
			}
			return true;
		}
	};

	const editor = {
		cm: cmView,
		getValue() {
			return cmState.doc.toString();
		}
	};

	return {
		editor,
		cmView,
		getDoc: () => cmState.doc.toString(),
		applyDocEdit(changes) {
			const tr = cmState.update({ changes });
			cmState = tr.state;
			return tr.changes;
		},
		undoOnce() {
			return undo({
				state: cmState,
				dispatch(tr) {
					cmState = tr.state;
				}
			});
		},
		redoOnce() {
			return redo({
				state: cmState,
				dispatch(tr) {
					cmState = tr.state;
				}
			});
		},
		getUndoDepth: () => undoDepth(cmState),
		getRedoDepth: () => redoDepth(cmState)
	};
}

const DEFAULT_BOX_STYLE = {
	presetId: "main-flow",
	presetName: "Main Flow",
	arrowType: "straight,box",
	color: "#1e90ff",
	boxColor: "#60a5fa",
	lineStyle: "solid",
	arrowhead: "default"
};

const MARGIN_DASHED_STYLE = {
	presetId: "fault-alarm",
	presetName: "Fault / Alarm",
	arrowType: "margin",
	color: "#ef4444",
	lineStyle: "dashed",
	arrowhead: "default",
	labelOrientation: "vertical"
};

describe("Phase 1 Connect Validation & Change Builder", () => {
	test("allocateNextArrowId finds lowest non-colliding a<N> from real document tokens", () => {
		const doc = "First {a1|#1e90ff} to {a1}.\nCode `{a2|red}` ignored.\nSecond {a3|#22c55e} to {a3}.";
		assert.equal(allocateNextArrowId(doc), "a2");
	});

	test("isRangeInExcludedMarkdown blocks inline code, fenced code, indented code, and inline/block math", () => {
		const doc = [
			"Normal Alpha here.",
			"Inline `Beta` and double ``Gamma`` text.",
			"Math $x + y$ and block:",
			"$$",
			"Delta = 1",
			"$$",
			"```ts",
			"const Epsilon = 2;",
			"```",
			"    IndentedCodeLine"
		].join("\n");

		const alphaStart = doc.indexOf("Alpha");
		assert.equal(isRangeInExcludedMarkdown(doc, alphaStart, alphaStart + 5), false);

		for (const word of ["Beta", "Gamma", "x + y", "Delta", "Epsilon", "IndentedCodeLine"]) {
			const idx = doc.indexOf(word);
			assert.equal(isRangeInExcludedMarkdown(doc, idx, idx + word.length), true, word);
			const check = validateConnectRange(
				doc,
				{ from: idx, to: idx + word.length },
				{ isBox: true }
			);
			assert.equal(check.ok, false);
			assert.equal(check.reason, "excluded-context");
		}
	});

	test("validateConnectRange rejects empty, multiline box, reserved braces, and existing tag overlaps", () => {
		const doc = "Line one\nLine two\nWith { partial and {a1|#1e90ff}tag{a1}.";
		assert.equal(validateConnectRange(doc, { from: 0, to: 0 }, { isBox: true }).reason, "empty-selection");
		assert.equal(validateConnectRange(doc, { from: 0, to: doc.indexOf("two") + 3 }, { isBox: true }).reason, "multiline-box");
		assert.equal(validateConnectRange(doc, { from: 0, to: doc.indexOf("two") + 3 }, { isBox: false }).ok, true);

		const bracesFrom = doc.indexOf("{ partial");
		assert.equal(
			validateConnectRange(doc, { from: bracesFrom, to: bracesFrom + 9 }, { isBox: true }).reason,
			"contains-reserved-braces"
		);

		const existingTagStart = doc.indexOf("{a1|#1e90ff}");
		assert.equal(
			validateConnectRange(doc, { from: existingTagStart - 2, to: existingTagStart + 5 }, { isBox: true }).reason,
			"overlaps-existing-token"
		);
		assert.equal(
			validateConnectRange(doc, { from: existingTagStart + 1, to: existingTagStart + 4 }, { isBox: false }).reason,
			"overlaps-existing-token"
		);
	});
});

describe("Phase 1 Atomic Connect + Real CM6 Single-Step Undo/Redo & Parity", () => {
	test("forward, backward, forward-adjacent, and backward-adjacent box connections commit atomically and undo/redo in 1 step", () => {
		const scenarios = [
			{
				name: "forward",
				doc: "Alpha connects to Beta here.",
				sourceWord: "Alpha",
				targetWord: "Beta",
				expected: "{a1|#1e90ff, #60a5fa|straight,box}Alpha{/a1} connects to {a1|box}Beta{/a1} here.",
				expectedStartBeforeEnd: true
			},
			{
				name: "backward",
				doc: "Beta receives from Alpha here.",
				sourceWord: "Alpha",
				targetWord: "Beta",
				expected: "{a1|box}Beta{/a1} receives from {a1|#1e90ff, #60a5fa|straight,box}Alpha{/a1} here.",
				expectedStartBeforeEnd: false
			},
			{
				name: "forward-adjacent",
				doc: "AlphaBeta",
				sourceWord: "Alpha",
				targetWord: "Beta",
				expected: "{a1|#1e90ff, #60a5fa|straight,box}Alpha{/a1}{a1|box}Beta{/a1}",
				expectedStartBeforeEnd: true
			},
			{
				name: "backward-adjacent",
				doc: "BetaAlpha",
				sourceWord: "Alpha",
				targetWord: "Beta",
				expected: "{a1|box}Beta{/a1}{a1|#1e90ff, #60a5fa|straight,box}Alpha{/a1}",
				expectedStartBeforeEnd: false
			}
		];

		for (const sc of scenarios) {
			const harness = createCmEditorHarness(sc.doc);
			const machine = new ConnectionStateMachine();
			const sFrom = sc.doc.indexOf(sc.sourceWord);
			const sTo = sFrom + sc.sourceWord.length;
			const tFrom = sc.doc.indexOf(sc.targetWord);
			const tTo = tFrom + sc.targetWord.length;

			const started = machine.start({
				documentId: "note.md",
				docText: harness.getDoc(),
				from: sFrom,
				to: sTo,
				isLivePreview: true,
				style: DEFAULT_BOX_STYLE
			});
			assert.equal(started.ok, true, sc.name);

			const targetRes = machine.updateTargetSelection({
				documentId: "note.md",
				docText: harness.getDoc(),
				from: tFrom,
				to: tTo,
				isLivePreview: true
			});
			assert.equal(targetRes.ok, true, sc.name);
			assert.equal(machine.getState().targetValid, true, sc.name);

			const committed = executeConnectCommit(machine, harness.editor, {
				documentId: "note.md",
				docText: harness.getDoc(),
				isLivePreview: true
			});
			assert.equal(committed.ok, true, sc.name);
			assert.equal(committed.arrowId, "a1");
			assert.equal(machine.getState().status, "idle");
			assert.equal(harness.getDoc(), sc.expected, sc.name);

			// Live Preview token scan & document-order box pairing must have non-inverted spans
			const lpTokens = scanDocumentArrowTokens(harness.getDoc()).map((token) => ({
				from: token.from,
				to: token.to,
				arrowData: token.data
			}));
			const lpCollections = collectArrowIdentifierPosData(lpTokens);
			assert.equal(lpCollections.length, 1);
			const pairs = pairBoxDecorationsInDocumentOrder(lpCollections[0]);
			assert.equal(pairs.length, 2, `${sc.name} box pair count`);
			for (const pair of pairs) {
				assert.ok(pair.open.to <= pair.close.from, `${sc.name} non-inverted box span`);
			}

			// Reading View metadata parity
			const rvMeta = parseDocArrowMeta(harness.getDoc());
			assert.equal(rvMeta.has("a1"), true);
			assert.equal(rvMeta.get("a1").startBeforeEnd, sc.expectedStartBeforeEnd, sc.name);

			// Single-step Undo restores exact original text
			assert.equal(harness.getUndoDepth(), 1, sc.name);
			assert.equal(harness.undoOnce(), true);
			assert.equal(harness.getDoc(), sc.doc, sc.name);

			// Single-step Redo restores full connection
			assert.equal(harness.getRedoDepth(), 1, sc.name);
			assert.equal(harness.redoOnce(), true);
			assert.equal(harness.getDoc(), sc.expected, sc.name);
		}
	});

	test("non-box margin preset supports forward, backward, and adjacent spans preserving original text + single-step undo", () => {
		const scenarios = [
			{
				name: "nonbox-forward",
				doc: "Source item\nTarget item",
				sWord: "Source item",
				tWord: "Target item",
				expected: "Source item {a1|#ef4444|style=dashed}\nTarget item {a1}"
			},
			{
				name: "nonbox-backward",
				doc: "Target item\nSource item",
				sWord: "Source item",
				tWord: "Target item",
				expected: "Target item {a1}\nSource item {a1|#ef4444|style=dashed}"
			},
			{
				name: "nonbox-forward-adjacent",
				doc: "AlphaBeta",
				sWord: "Alpha",
				tWord: "Beta",
				expected: "Alpha {a1|#ef4444|style=dashed}Beta {a1}"
			},
			{
				name: "nonbox-backward-adjacent",
				doc: "BetaAlpha",
				sWord: "Alpha",
				tWord: "Beta",
				expected: "Beta {a1}Alpha {a1|#ef4444|style=dashed}"
			}
		];

		for (const sc of scenarios) {
			const harness = createCmEditorHarness(sc.doc);
			const machine = new ConnectionStateMachine();
			const sFrom = sc.doc.indexOf(sc.sWord);
			const tFrom = sc.doc.indexOf(sc.tWord);

			assert.equal(
				machine.start({
					documentId: "note.md",
					docText: harness.getDoc(),
					from: sFrom,
					to: sFrom + sc.sWord.length,
					isLivePreview: true,
					style: MARGIN_DASHED_STYLE
				}).ok,
				true
			);
			const committed = executeConnectCommit(machine, harness.editor, {
				documentId: "note.md",
				docText: harness.getDoc(),
				isLivePreview: true,
				targetFrom: tFrom,
				targetTo: tFrom + sc.tWord.length,
				defaultLabelOrientation: "vertical"
			});
			assert.equal(committed.ok, true, sc.name);
			assert.equal(harness.getDoc(), sc.expected, sc.name);
			assert.equal(parseDocArrowMeta(harness.getDoc()).has("a1"), true);
			assert.equal(harness.undoOnce(), true);
			assert.equal(harness.getDoc(), sc.doc, sc.name);
		}
	});
});

describe("Phase 1 ConnectionStateMachine Anchor & Boundary Safety", () => {
	test("maps source offsets safely across edits before/after source and commits at shifted positions", () => {
		const harness = createCmEditorHarness("Start Alpha end Beta done.");
		const machine = new ConnectionStateMachine();
		const initialS = harness.getDoc().indexOf("Alpha");

		machine.start({
			documentId: "doc.md",
			docText: harness.getDoc(),
			from: initialS,
			to: initialS + 5,
			isLivePreview: true,
			style: DEFAULT_BOX_STYLE
		});

		// Insert text before source
		const changeBefore = harness.applyDocEdit({ from: 0, to: 0, insert: "Prefix " });
		const map1 = machine.handleDocumentChange(changeBefore, harness.getDoc());
		assert.equal(map1.ok, true);
		assert.equal(machine.getState().docRevision, 1);

		const shiftedS = harness.getDoc().indexOf("Alpha");
		assert.equal(machine.getState().sourceFrom, shiftedS);
		assert.equal(machine.getState().sourceTo, shiftedS + 5);

		// Insert text after source
		const afterPos = shiftedS + 5;
		const changeAfter = harness.applyDocEdit({ from: afterPos, to: afterPos, insert: " extra" });
		const map2 = machine.handleDocumentChange(changeAfter, harness.getDoc());
		assert.equal(map2.ok, true);
		assert.equal(machine.getState().docRevision, 2);

		const tFrom = harness.getDoc().indexOf("Beta");
		const res = executeConnectCommit(machine, harness.editor, {
			documentId: "doc.md",
			docText: harness.getDoc(),
			isLivePreview: true,
			targetFrom: tFrom,
			targetTo: tFrom + 4,
			expectedRevision: 2
		});
		assert.equal(res.ok, true);
		assert.equal(
			harness.getDoc(),
			"Prefix Start {a1|#1e90ff, #60a5fa|straight,box}Alpha{/a1} extra end {a1|box}Beta{/a1} done."
		);
	});

	test("auto-cancels safely when anchored source is deleted, mutated inside, replaced identically, or moved into code", () => {
		// 1. Deletion of source
		{
			const harness = createCmEditorHarness("First Alpha Second Beta");
			const machine = new ConnectionStateMachine();
			const sFrom = harness.getDoc().indexOf("Alpha");
			machine.start({
				documentId: "doc.md",
				docText: harness.getDoc(),
				from: sFrom,
				to: sFrom + 5,
				isLivePreview: true,
				style: DEFAULT_BOX_STYLE
			});
			const cd = harness.applyDocEdit({ from: sFrom, to: sFrom + 5, insert: "" });
			const res = machine.handleDocumentChange(cd, harness.getDoc());
			assert.equal(res.ok, false);
			assert.equal(res.reason, "source-modified");
			assert.equal(machine.getState().status, "idle");
		}

		// 2. Insertion inside source
		{
			const harness = createCmEditorHarness("First Alpha Second Beta");
			const machine = new ConnectionStateMachine();
			const sFrom = harness.getDoc().indexOf("Alpha");
			machine.start({
				documentId: "doc.md",
				docText: harness.getDoc(),
				from: sFrom,
				to: sFrom + 5,
				isLivePreview: true,
				style: DEFAULT_BOX_STYLE
			});
			const cd = harness.applyDocEdit({ from: sFrom + 2, to: sFrom + 2, insert: "X" });
			const res = machine.handleDocumentChange(cd, harness.getDoc());
			assert.equal(res.ok, false);
			assert.equal(res.reason, "source-modified");
			assert.equal(machine.getState().status, "idle");
		}

		// 3. Same-text replacement spanning source
		{
			const harness = createCmEditorHarness("First Alpha Second Beta");
			const machine = new ConnectionStateMachine();
			const sFrom = harness.getDoc().indexOf("Alpha");
			machine.start({
				documentId: "doc.md",
				docText: harness.getDoc(),
				from: sFrom,
				to: sFrom + 5,
				isLivePreview: true,
				style: DEFAULT_BOX_STYLE
			});
			const cd = harness.applyDocEdit({ from: sFrom, to: sFrom + 5, insert: "Alpha" });
			const res = machine.handleDocumentChange(cd, harness.getDoc());
			assert.equal(res.ok, false);
			assert.equal(res.reason, "source-modified");
			assert.equal(machine.getState().status, "idle");
		}

		// 4. Wrapping source in backticks -> source-invalidated
		{
			const harness = createCmEditorHarness("First Alpha Second Beta");
			const machine = new ConnectionStateMachine();
			const sFrom = harness.getDoc().indexOf("Alpha");
			machine.start({
				documentId: "doc.md",
				docText: harness.getDoc(),
				from: sFrom,
				to: sFrom + 5,
				isLivePreview: true,
				style: DEFAULT_BOX_STYLE
			});
			const cd = harness.applyDocEdit([
				{ from: sFrom, to: sFrom, insert: "`" },
				{ from: sFrom + 5, to: sFrom + 5, insert: "`" }
			]);
			const res = machine.handleDocumentChange(cd, harness.getDoc());
			assert.equal(res.ok, false);
			assert.equal(res.reason, "source-invalidated");
			assert.equal(machine.getState().status, "idle");
		}
	});

	test("protects against doc switch, non-Live-Preview, stale snapshot at commit, overlapping target, and unavailable CM6 dispatch", () => {
		const doc = "Alpha text Beta";
		const machine = new ConnectionStateMachine();

		// Reject starting in Reading View / Source Mode
		assert.equal(
			machine.start({
				documentId: "a.md",
				docText: doc,
				from: 0,
				to: 5,
				isLivePreview: false,
				style: DEFAULT_BOX_STYLE
			}).reason,
			"not-live-preview"
		);

		assert.equal(
			machine.start({
				documentId: "a.md",
				docText: doc,
				from: 0,
				to: 5,
				isLivePreview: true,
				style: DEFAULT_BOX_STYLE
			}).ok,
			true
		);

		// Target overlapping source marks targetValid = false without cancelling source
		const overlapRes = machine.updateTargetSelection({
			documentId: "a.md",
			docText: doc,
			from: 3,
			to: 10,
			isLivePreview: true
		});
		assert.equal(overlapRes.ok, true);
		assert.equal(machine.getState().targetValid, false);
		assert.equal(machine.getState().targetReason, "source-target-overlap");

		// Document switch auto-cancels safely
		const switchRes = machine.updateTargetSelection({
			documentId: "b.md",
			docText: "Other note",
			from: 0,
			to: 5,
			isLivePreview: true
		});
		assert.equal(switchRes.ok, false);
		assert.equal(switchRes.reason, "document-switch");
		assert.equal(machine.getState().status, "idle");

		// Stale sourceText at commit cancels cleanly with zero mutation
		machine.start({
			documentId: "a.md",
			docText: doc,
			from: 0,
			to: 5,
			isLivePreview: true,
			style: DEFAULT_BOX_STYLE
		});
		const noCmEditor = { getValue: () => doc };
		const unavailRes = executeConnectCommit(machine, noCmEditor, {
			documentId: "a.md",
			docText: doc,
			isLivePreview: true,
			targetFrom: 11,
			targetTo: 15
		});
		assert.equal(unavailRes.ok, false);
		assert.equal(unavailRes.reason, "atomic-unavailable");

		const staleCommit = machine.prepareCommit({
			documentId: "a.md",
			docText: "Omega text Beta",
			isLivePreview: true,
			targetFrom: 11,
			targetTo: 15
		});
		assert.equal(staleCommit.ok, false);
		assert.equal(staleCommit.reason, "source-stale");
		assert.equal(machine.getState().status, "idle");
	});

	test("handles empty presets array fallback cleanly and guards multiline preset switch", () => {
		const emptyPresetSettings = normalizeLoadedSettings({
			...DEFAULT_SETTINGS,
			defaultArrowColor: "#22c55e",
			presets: []
		});
		assert.deepEqual(emptyPresetSettings.presets, []);
		const fallback = resolveDefaultConnectStyle(emptyPresetSettings);
		assert.equal(fallback.presetId, null);
		assert.equal(fallback.arrowType, "straight,box");
		assert.equal(fallback.color, "#22c55e");

		// Empty defaultArrowColor falls back to #1e90ff
		const blankColorFallback = resolveDefaultConnectStyle({
			...emptyPresetSettings,
			defaultArrowColor: ""
		});
		assert.equal(blankColorFallback.color, "#1e90ff");

		// Switching non-box -> box on multiline source is rejected without dropping session
		const doc = "Line one\nLine two\nTarget";
		const machine = new ConnectionStateMachine();
		const nonBoxStyle = presetToConnectStyle({
			id: "m",
			name: "Margin",
			arrowType: "margin",
			color: "#ef4444",
			lineStyle: "solid",
			arrowhead: "default"
		});
		assert.equal(
			machine.start({
				documentId: "m.md",
				docText: doc,
				from: 0,
				to: doc.indexOf("Line two") + 8,
				isLivePreview: true,
				style: nonBoxStyle
			}).ok,
			true
		);

		const switchStyleRes = machine.selectStyle(DEFAULT_BOX_STYLE, doc);
		assert.equal(switchStyleRes.ok, false);
		assert.equal(switchStyleRes.reason, "multiline-box");
		assert.equal(machine.getState().status, "source_selected");
		assert.equal(machine.getState().style.arrowType, "margin");
	});

	test("commitWithLiveSelection ignores stale debounced destination and enforces live editor selection", () => {
		const doc = "Alpha then OldTarget then NewTarget then `CodeTarget`.";
		const harness = createCmEditorHarness(doc);
		const machine = new ConnectionStateMachine();
		const sFrom = doc.indexOf("Alpha");
		const oldFrom = doc.indexOf("OldTarget");
		const newFrom = doc.indexOf("NewTarget");
		const codeFrom = doc.indexOf("CodeTarget");

		assert.equal(
			machine.start({
				documentId: "live.md",
				docText: harness.getDoc(),
				from: sFrom,
				to: sFrom + 5,
				isLivePreview: true,
				style: DEFAULT_BOX_STYLE
			}).ok,
			true
		);

		// Debounced state stores OldTarget
		assert.equal(
			machine.updateTargetSelection({
				documentId: "live.md",
				docText: harness.getDoc(),
				from: oldFrom,
				to: oldFrom + 9,
				isLivePreview: true
			}).ok,
			true
		);
		assert.equal(machine.getState().targetValid, true);

		// 1. Live selection collapsed -> rejects cleanly, does NOT commit stale OldTarget
		const emptyLive = commitWithLiveSelection(machine, harness.editor, {
			documentId: "live.md",
			docText: harness.getDoc(),
			from: oldFrom,
			to: oldFrom,
			isLivePreview: true
		});
		assert.equal(emptyLive.ok, false);
		assert.equal(emptyLive.reason, "empty-selection");
		assert.equal(harness.getDoc(), doc);
		assert.equal(machine.getState().status, "source_selected");
		assert.equal(machine.getState().targetValid, false);

		// Re-prime stale valid target OldTarget, then pass live invalid `CodeTarget` before debounce sync
		machine.updateTargetSelection({
			documentId: "live.md",
			docText: harness.getDoc(),
			from: oldFrom,
			to: oldFrom + 9,
			isLivePreview: true
		});
		const codeLive = commitWithLiveSelection(machine, harness.editor, {
			documentId: "live.md",
			docText: harness.getDoc(),
			from: codeFrom,
			to: codeFrom + 10,
			isLivePreview: true
		});
		assert.equal(codeLive.ok, false);
		assert.equal(codeLive.reason, "excluded-context");
		assert.equal(harness.getDoc(), doc);
		assert.equal(machine.getState().targetValid, false);

		// 2. Re-prime stale OldTarget, then commit against valid live NewTarget before debounce sync
		machine.updateTargetSelection({
			documentId: "live.md",
			docText: harness.getDoc(),
			from: oldFrom,
			to: oldFrom + 9,
			isLivePreview: true
		});
		const newLive = commitWithLiveSelection(machine, harness.editor, {
			documentId: "live.md",
			docText: harness.getDoc(),
			from: newFrom,
			to: newFrom + 9,
			isLivePreview: true
		});
		assert.equal(newLive.ok, true);
		assert.equal(machine.getState().status, "idle");
		assert.equal(
			harness.getDoc(),
			"{a1|#1e90ff, #60a5fa|straight,box}Alpha{/a1} then OldTarget then {a1|box}NewTarget{/a1} then `CodeTarget`."
		);
	});

	test("buildPresetsSignature reflects boxColor, labelOrientation, and empty presets array", () => {
		assert.equal(buildPresetsSignature([]), "");
		const base = [
			{
				id: "main",
				name: "Main",
				color: "#1e90ff",
				boxColor: "#60a5fa",
				arrowType: "straight,box",
				lineStyle: "solid",
				arrowhead: "default",
				labelOrientation: "horizontal"
			}
		];
		const baseSig = buildPresetsSignature(base);
		assert.notEqual(
			buildPresetsSignature([{ ...base[0], boxColor: "#ef4444" }]),
			baseSig
		);
		assert.notEqual(
			buildPresetsSignature([{ ...base[0], labelOrientation: "vertical" }]),
			baseSig
		);
		assert.notEqual(
			buildPresetsSignature([{ ...base[0], color: "#22c55e" }]),
			baseSig
		);
	});

	test("shouldShowIdleToolbar hides Connect pill when unfocused, inactive, dragging, empty, or outside Live Preview", () => {
		const valid = {
			hasDocument: true,
			isLivePreview: true,
			isActiveLeaf: true,
			hasFocus: true,
			isDragging: false,
			selectionEmpty: false
		};
		assert.equal(shouldShowIdleToolbar(valid), true);
		assert.equal(shouldShowIdleToolbar({ ...valid, hasFocus: false }), false);
		assert.equal(shouldShowIdleToolbar({ ...valid, isActiveLeaf: false }), false);
		assert.equal(shouldShowIdleToolbar({ ...valid, isDragging: true }), false);
		assert.equal(shouldShowIdleToolbar({ ...valid, isLivePreview: false }), false);
		assert.equal(shouldShowIdleToolbar({ ...valid, hasDocument: false }), false);
		assert.equal(shouldShowIdleToolbar({ ...valid, selectionEmpty: true }), false);
	});
});

/**
 * Simulated DOM, timer, and Obsidian workspace host + real CM6 EditorState/transactions.
 * Exercises production `ConnectionController` and `FloatingConnectToolbar` code paths.
 * Note: actual Mac/iPhone Obsidian callouts, CSS layout geometry, and software keyboard
 * behavior remain covered separately by Owner `runtime-parity` verification.
 */
class FakeClassList {
	constructor(el) {
		this.el = el;
	}
	_getSet() {
		return new Set((this.el._className || "").split(/\s+/).filter(Boolean));
	}
	_commit(set) {
		this.el._className = Array.from(set).join(" ");
	}
	add(...tokens) {
		const s = this._getSet();
		for (const t of tokens) {
			if (t) s.add(t);
		}
		this._commit(s);
	}
	remove(...tokens) {
		const s = this._getSet();
		for (const t of tokens) {
			s.delete(t);
		}
		this._commit(s);
	}
	toggle(token, force) {
		const s = this._getSet();
		const next = force !== undefined ? Boolean(force) : !s.has(token);
		if (next) s.add(token);
		else s.delete(token);
		this._commit(s);
		return next;
	}
	contains(token) {
		return this._getSet().has(token);
	}
}

class FakeElement {
	constructor(tagName = "div") {
		this.tagName = tagName.toUpperCase();
		this._className = "";
		this.classList = new FakeClassList(this);
		this.style = {};
		this.attributes = {};
		this.textContent = "";
		this.title = "";
		this.type = "";
		this.disabled = false;
		this.children = [];
		this.parentElement = null;
		this.listeners = new Map();
		this._isRoot = false;
		this._rect = { left: 0, top: 0, width: 640, height: 480 };
	}
	get className() {
		return this._className;
	}
	set className(val) {
		this._className = String(val || "");
	}
	get isConnected() {
		let cur = this;
		while (cur) {
			if (cur._isRoot) return true;
			cur = cur.parentElement;
		}
		return false;
	}
	appendChild(child) {
		child.parentElement = this;
		this.children.push(child);
		return child;
	}
	remove() {
		if (!this.parentElement) return;
		this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
		this.parentElement = null;
	}
	empty() {
		for (const child of this.children) {
			child.parentElement = null;
		}
		this.children = [];
	}
	setAttribute(k, v) {
		this.attributes[k] = String(v);
	}
	getAttribute(k) {
		return k in this.attributes ? this.attributes[k] : null;
	}
	closest(selector) {
		const cls = selector.startsWith(".") ? selector.slice(1) : selector;
		let cur = this;
		while (cur) {
			if (cur.classList.contains(cls)) return cur;
			cur = cur.parentElement;
		}
		return null;
	}
	contains(target) {
		if (this === target) return true;
		return this.children.some((c) => c.contains(target));
	}
	getBoundingClientRect() {
		return {
			left: this._rect.left,
			top: this._rect.top,
			right: this._rect.left + this._rect.width,
			bottom: this._rect.top + this._rect.height,
			width: this._rect.width,
			height: this._rect.height
		};
	}
	addEventListener(type, fn) {
		const list = this.listeners.get(type) ?? [];
		list.push(fn);
		this.listeners.set(type, list);
	}
	removeEventListener(type, fn) {
		const list = this.listeners.get(type);
		if (!list) return;
		this.listeners.set(
			type,
			list.filter((item) => item !== fn)
		);
	}
	dispatchEvent(ev) {
		const eventObj = {
			type: ev.type,
			defaultPrevented: false,
			propagationStopped: false,
			preventDefault() {
				this.defaultPrevented = true;
			},
			stopPropagation() {
				this.propagationStopped = true;
			}
		};
		const list = [...(this.listeners.get(ev.type) ?? [])];
		for (const fn of list) {
			fn(eventObj);
		}
		return eventObj;
	}
	querySelector(selector) {
		return this.querySelectorAll(selector)[0] ?? null;
	}
	querySelectorAll(selector) {
		const cls = selector.startsWith(".") ? selector.slice(1) : selector;
		const matches = [];
		const walk = (node) => {
			for (const child of node.children) {
				if (child.classList.contains(cls)) matches.push(child);
				walk(child);
			}
		};
		walk(this);
		return matches;
	}
}

async function withControllerHarness(options, fn) {
	const prevGlobals = {
		HTMLElement: globalThis.HTMLElement,
		document: globalThis.document,
		window: globalThis.window,
		testPlatform: globalThis.__maTestPlatform
	};

	let nextTimerId = 1;
	const pendingTimers = new Map();
	const windowListeners = new Map();
	const documentListeners = new Map();
	const vvListeners = new Map();

	const attachListener = (map, type, fn) => {
		const list = map.get(type) ?? [];
		list.push(fn);
		map.set(type, list);
	};
	const detachListener = (map, type, fn) => {
		const list = map.get(type);
		if (!list) return;
		map.set(
			type,
			list.filter((item) => item !== fn)
		);
	};
	const emitListeners = (map, ev) => {
		const list = [...(map.get(ev.type) ?? [])];
		for (const fn of list) {
			fn(ev);
		}
	};
	const countListeners = (map) => {
		let count = 0;
		for (const list of map.values()) count += list.length;
		return count;
	};

	const fakeWindow = {
		visualViewport: {
			width: 390,
			height: 600,
			offsetTop: 0,
			offsetLeft: 0,
			addEventListener(type, fn) {
				attachListener(vvListeners, type, fn);
			},
			removeEventListener(type, fn) {
				detachListener(vvListeners, type, fn);
			},
			dispatchEvent(ev) {
				emitListeners(vvListeners, ev);
			},
			listenerCount() {
				return countListeners(vvListeners);
			}
		},
		setTimeout(cb, _ms) {
			const id = nextTimerId++;
			pendingTimers.set(id, cb);
			return id;
		},
		clearTimeout(id) {
			pendingTimers.delete(id);
		},
		flushTimers() {
			const entries = Array.from(pendingTimers.entries());
			pendingTimers.clear();
			for (const [, cb] of entries) {
				cb();
			}
		},
		pendingTimerCount() {
			return pendingTimers.size;
		},
		addEventListener(type, fn) {
			attachListener(windowListeners, type, fn);
		},
		removeEventListener(type, fn) {
			detachListener(windowListeners, type, fn);
		},
		dispatchEvent(ev) {
			emitListeners(windowListeners, ev);
		},
		listenerCount() {
			return countListeners(windowListeners);
		}
	};

	const fakeDocument = {
		createElement(tag) {
			return new FakeElement(tag);
		},
		addEventListener(type, fn) {
			attachListener(documentListeners, type, fn);
		},
		removeEventListener(type, fn) {
			detachListener(documentListeners, type, fn);
		},
		dispatchEvent(ev) {
			emitListeners(documentListeners, ev);
		},
		listenerCount() {
			return countListeners(documentListeners);
		}
	};

	globalThis.HTMLElement = FakeElement;
	globalThis.document = fakeDocument;
	globalThis.window = fakeWindow;
	globalThis.__maTestPlatform = { isMobile: Boolean(options?.isMobile), isIosApp: Boolean(options?.isMobile) };

	try {
		let settings = normalizeLoadedSettings({
			...DEFAULT_SETTINGS,
			presets: DEFAULT_PRESETS.map((p) => ({ ...p })),
			...(options?.settings ?? {})
		});
		const insertedArrows = [];
		let controller = null;
		let updateListenerFn = null;
		let domHandlers = null;
		let keyBindings = [];

		const makeLeafHarness = (leafId, filePath, docText) => {
			const hostEl = new FakeElement("div");
			hostEl._isRoot = true;
			hostEl.className = "markdown-source-view mod-cm6";
			hostEl._rect = { left: 0, top: 0, width: 700, height: 500 };

			const cmDomEl = new FakeElement("div");
			cmDomEl.className = "cm-editor";
			hostEl.appendChild(cmDomEl);

			let cmState = EditorState.create({
				doc: docText,
				extensions: [history()]
			});
			let livePreview = options?.livePreview ?? true;
			let mode = options?.mode ?? "source";
			let focused = true;
			const highlightEffects = [];

			const viewProxy = {
				dom: cmDomEl,
				get hasFocus() {
					return focused;
				},
				setFocused(v) {
					focused = Boolean(v);
				},
				get state() {
					return {
						get doc() {
							return cmState.doc;
						},
						get selection() {
							return cmState.selection;
						},
						field(_f, _missing) {
							return livePreview;
						}
					};
				},
				coordsAtPos(_pos) {
					return { left: 120, right: 200, top: 140, bottom: 160 };
				},
				dispatch(spec) {
					if (spec?.effects !== undefined) {
						highlightEffects.push(spec.effects);
					}
					const hasStateChange = spec?.changes !== undefined || spec?.selection !== undefined;
					if (hasStateChange) {
						const tr = cmState.update({
							...(spec.changes !== undefined ? { changes: spec.changes } : {}),
							...(spec.selection !== undefined ? { selection: spec.selection } : {})
						});
						cmState = tr.state;
						if (updateListenerFn) {
							updateListenerFn({
								view: viewProxy,
								state: viewProxy.state,
								docChanged: tr.docChanged,
								selectionSet: Boolean(spec.selection !== undefined || tr.selection),
								changes: tr.changes,
								viewportChanged: false,
								geometryChanged: false
							});
						}
					}
				}
			};

			const editor = {
				cm: viewProxy,
				getValue() {
					return cmState.doc.toString();
				}
			};

			const markdownView = {
				__isMarkdownView: true,
				file: filePath ? { path: filePath } : null,
				leaf: { id: leafId },
				editor,
				getMode() {
					return mode;
				},
				setMode(nextMode, nextLivePreview) {
					mode = nextMode;
					if (nextLivePreview !== undefined) {
						livePreview = nextLivePreview;
					}
				}
			};

			return {
				hostEl,
				viewProxy,
				editor,
				markdownView,
				highlightEffects,
				getDoc: () => cmState.doc.toString(),
				select(from, to) {
					viewProxy.dispatch({ selection: { anchor: from, head: to } });
				},
				edit(changes) {
					viewProxy.dispatch({ changes });
				},
				undoOnce() {
					return undo({
						state: cmState,
						dispatch(tr) {
							cmState = tr.state;
						}
					});
				},
				setFilePath(nextPath) {
					markdownView.file = nextPath ? { path: nextPath } : null;
				}
			};
		};

		const leafA = makeLeafHarness("leaf-a", "NoteA.md", options?.docA ?? "Alpha connects to Beta end.");
		const leafB = makeLeafHarness("leaf-b", "NoteB.md", options?.docB ?? "OtherGamma and OtherDelta.");
		let activeLeaf = leafA;

		const app = {
			workspace: {
				getActiveViewOfType() {
					return activeLeaf.markdownView;
				},
				iterateAllLeaves(cb) {
					cb({ view: leafA.markdownView });
					cb({ view: leafB.markdownView });
				}
			}
		};

		controller = new ConnectionController(
			app,
			() => settings,
			(info) => {
				insertedArrows.push(info);
			}
		);

		for (const ext of controller.getEditorExtensions()) {
			if (ext?.__maExt === "updateListener") updateListenerFn = ext.listener;
			else if (ext?.__maExt === "domEventHandlers") domHandlers = ext.handlers;
			else if (ext?.__maExt === "keymap") keyBindings = ext.bindings;
		}

		await fn({
			controller,
			fakeWindow,
			fakeDocument,
			leafA,
			leafB,
			insertedArrows,
			getSettings: () => settings,
			setSettings(next) {
				settings = next;
			},
			setActiveLeaf(next) {
				activeLeaf = next;
			},
			setMobile(nextMobile) {
				globalThis.__maTestPlatform = { isMobile: Boolean(nextMobile), isIosApp: Boolean(nextMobile) };
			},
			getDomHandlers: () => domHandlers,
			getKeyBindings: () => keyBindings,
			flushMicrotasks: () => Promise.resolve()
		});

		controller.destroy();
	} finally {
		globalThis.HTMLElement = prevGlobals.HTMLElement;
		globalThis.document = prevGlobals.document;
		globalThis.window = prevGlobals.window;
		globalThis.__maTestPlatform = prevGlobals.testPlatform;
	}
}

describe("Phase 1 ConnectionController & FloatingConnectToolbar Integration (Simulated Host + Real CM6)", () => {
	test("handleConnectCommand enforces Live Preview, anchors source, commits atomically, undoes in 1 step, and clears UI", async () => {
		await withControllerHarness({}, async ({ controller, leafA, insertedArrows, flushMicrotasks }) => {
			// Reject when outside Live Preview (Reading View / Source Mode)
			leafA.markdownView.setMode("preview", false);
			leafA.select(0, 5);
			controller.handleConnectCommand(leafA.editor);
			assert.equal(controller.getDebugSnapshot().status, "idle");
			assert.equal(leafA.getDoc(), "Alpha connects to Beta end.");

			// Restore Live Preview and start via command
			leafA.markdownView.setMode("source", true);
			const sFrom = leafA.getDoc().indexOf("Alpha");
			leafA.select(sFrom, sFrom + 5);
			controller.handleConnectCommand(leafA.editor);

			const afterStart = controller.getDebugSnapshot();
			assert.equal(afterStart.status, "source_selected");
			assert.deepEqual(afterStart.sourceRange, { from: sFrom, to: sFrom + 5 });
			assert.deepEqual(leafA.highlightEffects.at(-1), { from: sFrom, to: sFrom + 5 });

			const pill = leafA.hostEl.querySelector(".more-arrows-connect-pill");
			const dock = leafA.hostEl.querySelector(".more-arrows-connect-dock");
			const confirmBtn = leafA.hostEl.querySelector(".more-arrows-connect-confirm");
			assert.equal(pill.classList.contains("is-hidden"), true);
			assert.equal(dock.classList.contains("is-hidden"), false);
			assert.equal(confirmBtn.disabled, true);

			// Select destination and commit via command
			const tFrom = leafA.getDoc().indexOf("Beta");
			leafA.select(tFrom, tFrom + 4);
			controller.handleConnectCommand(leafA.editor);
			await flushMicrotasks();

			assert.equal(controller.getDebugSnapshot().status, "idle");
			assert.deepEqual(leafA.highlightEffects.at(-1), null);
			assert.equal(dock.classList.contains("is-hidden"), true);
			assert.deepEqual(insertedArrows, [{ id: "a1", isBox: true }]);
			assert.equal(
				leafA.getDoc(),
				"{a1|#1e90ff, #60a5fa|straight,box}Alpha{/a1} connects to {a1|box}Beta{/a1} end."
			);

			assert.equal(leafA.undoOnce(), true);
			assert.equal(leafA.getDoc(), "Alpha connects to Beta end.");
		});
	});

	test("toolbar progressive disclosure, preset chip click, and live-selection commit guard (ignoring stale debounced target)", async () => {
		await withControllerHarness(
			{ docA: "Alpha then OldTarget then NewTarget done." },
			async ({ controller, fakeWindow, leafA, insertedArrows, flushMicrotasks }) => {
				// Selecting source -> debounce shows minimal [Connect] pill only
				const sFrom = leafA.getDoc().indexOf("Alpha");
				leafA.select(sFrom, sFrom + 5);
				assert.ok(fakeWindow.pendingTimerCount() > 0);
				fakeWindow.flushTimers();

				const pill = leafA.hostEl.querySelector(".more-arrows-connect-pill");
				const dock = leafA.hostEl.querySelector(".more-arrows-connect-dock");
				assert.equal(pill.classList.contains("is-hidden"), false);
				assert.equal(dock.classList.contains("is-hidden"), true);

				// Click [Connect] button on pill -> enters Connect Mode & shows Dock Bar
				const pillBtn = leafA.hostEl.querySelector(".more-arrows-connect-btn");
				pillBtn.dispatchEvent({ type: "click" });
				assert.equal(controller.getDebugSnapshot().status, "source_selected");
				assert.equal(pill.classList.contains("is-hidden"), true);
				assert.equal(dock.classList.contains("is-hidden"), false);

				// Select OldTarget + flush debounce -> [Connect Here] enabled
				const oldFrom = leafA.getDoc().indexOf("OldTarget");
				leafA.select(oldFrom, oldFrom + 9);
				fakeWindow.flushTimers();
				const confirmBtn = leafA.hostEl.querySelector(".more-arrows-connect-confirm");
				assert.equal(confirmBtn.disabled, false);

				// Switch preset chip to Fault / Alarm (margin, dashed)
				const chips = leafA.hostEl.querySelectorAll(".more-arrows-preset-chip");
				assert.equal(chips.length, 3);
				chips[1].dispatchEvent({ type: "click" });
				assert.equal(controller.getDebugSnapshot().style.presetId, "fault-alarm");
				assert.equal(chips[1].classList.contains("is-active"), true);
				assert.equal(chips[1].getAttribute("aria-pressed"), "true");

				// Move selection to NewTarget WITHOUT flushing debounce, then click [Connect Here]
				const newFrom = leafA.getDoc().indexOf("NewTarget");
				leafA.select(newFrom, newFrom + 9);
				confirmBtn.dispatchEvent({ type: "click" });
				await flushMicrotasks();

				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.deepEqual(insertedArrows, [{ id: "a1", isBox: false }]);
				assert.equal(
					leafA.getDoc(),
					"Alpha {a1|#ef4444|style=dashed} then OldTarget then NewTarget {a1} done."
				);
			}
		);
	});

	test("Escape key cancels active Connect Mode cleanly without globally intercepting Enter; Cancel button resets safely", async () => {
		await withControllerHarness({}, async ({ controller, leafA, getKeyBindings, flushMicrotasks }) => {
			const keys = getKeyBindings().map((b) => b.key);
			assert.deepEqual(keys, ["Escape"]);
			assert.equal(keys.includes("Enter"), false);

			const escBinding = getKeyBindings()[0];
			// Idle: Escape passes through
			assert.equal(escBinding.run(), false);

			// Active: Escape cancels without doc mutation
			leafA.select(0, 5);
			controller.handleConnectCommand(leafA.editor);
			assert.equal(controller.getDebugSnapshot().status, "source_selected");
			assert.equal(escBinding.run(), true);
			await flushMicrotasks();

			assert.equal(controller.getDebugSnapshot().status, "idle");
			assert.deepEqual(leafA.highlightEffects.at(-1), null);
			assert.equal(leafA.getDoc(), "Alpha connects to Beta end.");

			// Start again and cancel via Dock [Cancel] button
			leafA.select(0, 5);
			controller.handleConnectCommand(leafA.editor);
			const dock = leafA.hostEl.querySelector(".more-arrows-connect-dock");
			const cancelBtn = leafA.hostEl.querySelector(".more-arrows-connect-cancel");
			assert.equal(dock.classList.contains("is-hidden"), false);
			cancelBtn.dispatchEvent({ type: "click" });
			await flushMicrotasks();

			assert.equal(controller.getDebugSnapshot().status, "idle");
			assert.equal(dock.classList.contains("is-hidden"), true);
			assert.equal(leafA.getDoc(), "Alpha connects to Beta end.");
		});
	});

	test("auto-cancels safely on workspace document switch, active-leaf switch, and leaving Live Preview", async () => {
		await withControllerHarness({}, async ({ controller, leafA, leafB, setActiveLeaf, flushMicrotasks }) => {
			// 1. file-open document switch
			leafA.select(0, 5);
			controller.handleConnectCommand(leafA.editor);
			assert.equal(controller.getDebugSnapshot().status, "source_selected");
			leafA.setFilePath("AnotherNote.md");
			controller.handleWorkspaceChange("file-open");
			await flushMicrotasks();
			assert.equal(controller.getDebugSnapshot().status, "idle");

			// 2. active-leaf-change
			leafA.setFilePath("NoteA.md");
			leafA.select(0, 5);
			controller.handleConnectCommand(leafA.editor);
			assert.equal(controller.getDebugSnapshot().status, "source_selected");
			setActiveLeaf(leafB);
			controller.handleWorkspaceChange("active-leaf-change");
			await flushMicrotasks();
			assert.equal(controller.getDebugSnapshot().status, "idle");

			// 3. layout-change into Reading View
			setActiveLeaf(leafA);
			leafA.select(0, 5);
			controller.handleConnectCommand(leafA.editor);
			assert.equal(controller.getDebugSnapshot().status, "source_selected");
			leafA.markdownView.setMode("preview", false);
			controller.handleWorkspaceChange("layout-change");
			await flushMicrotasks();
			assert.equal(controller.getDebugSnapshot().status, "idle");
			assert.equal(leafA.getDoc(), "Alpha connects to Beta end.");
		});
	});

	test("handles blur/focus timer cancellation, pointer drag suppression, live edits, and plugin unload cleanup", async () => {
		await withControllerHarness({}, async ({ controller, fakeWindow, leafA, getDomHandlers, flushMicrotasks }) => {
			const handlers = getDomHandlers();

			// Idle selection schedules debounce, then blur clears pending timer & keeps pill hidden
			leafA.select(0, 5);
			assert.ok(fakeWindow.pendingTimerCount() > 0);
			leafA.viewProxy.setFocused(false);
			handlers.blur({}, leafA.viewProxy);
			assert.equal(fakeWindow.pendingTimerCount(), 0);
			fakeWindow.flushTimers();

			// Ensure toolbar gets created cleanly when focused and hidden on blur even if timer ran
			leafA.viewProxy.setFocused(true);
			handlers.focus({}, leafA.viewProxy);
			fakeWindow.flushTimers();
			const pill = leafA.hostEl.querySelector(".more-arrows-connect-pill");
			assert.equal(pill.classList.contains("is-hidden"), false);

			// Pointer drag hides pill on pointerdown and restores on pointerup when focused
			handlers.pointerdown({}, leafA.viewProxy);
			assert.equal(pill.classList.contains("is-hidden"), true);
			handlers.pointerup({}, leafA.viewProxy);
			fakeWindow.flushTimers();
			assert.equal(pill.classList.contains("is-hidden"), false);

			// Blur cancels timer + hides pill cleanly
			leafA.viewProxy.setFocused(false);
			handlers.blur({}, leafA.viewProxy);
			assert.equal(pill.classList.contains("is-hidden"), true);
			assert.equal(fakeWindow.pendingTimerCount(), 0);

			// Live edits before source shift anchored offsets & highlight; edits inside source cancel cleanly
			leafA.viewProxy.setFocused(true);
			leafA.select(0, 5);
			controller.handleConnectCommand(leafA.editor);
			leafA.edit({ from: 0, to: 0, insert: "Prefix " });
			await flushMicrotasks();

			const shifted = controller.getDebugSnapshot();
			assert.equal(shifted.status, "source_selected");
			assert.deepEqual(shifted.sourceRange, { from: 7, to: 12 });
			assert.deepEqual(leafA.highlightEffects.at(-1), { from: 7, to: 12 });

			// Edit inside shifted source ("Alpha") auto-cancels Connect Mode
			leafA.edit({ from: 9, to: 9, insert: "X" });
			await flushMicrotasks();
			assert.equal(controller.getDebugSnapshot().status, "idle");

			// Destroy cleans timers and removes mounted DOM nodes
			leafA.select(0, 6);
			controller.handleConnectCommand(leafA.editor);
			controller.destroy();
			assert.equal(fakeWindow.pendingTimerCount(), 0);
			assert.equal(controller.getDebugSnapshot().status, "idle");
			assert.equal(leafA.hostEl.querySelector(".more-arrows-connect-dock"), null);
			assert.equal(leafA.hostEl.querySelector(".more-arrows-connect-pill"), null);
		});
	});

	test("scopes pointer-events and mousedown focus prevention strictly to toolbar buttons in DOM and styles.css", async () => {
		await withControllerHarness({}, async ({ controller, fakeWindow, leafA }) => {
			leafA.select(0, 5);
			fakeWindow.flushTimers();

			const pill = leafA.hostEl.querySelector(".more-arrows-connect-pill");
			const pillBtn = leafA.hostEl.querySelector(".more-arrows-connect-btn");
			assert.equal(pill.dispatchEvent({ type: "mousedown" }).defaultPrevented, false);
			assert.equal(pillBtn.dispatchEvent({ type: "mousedown" }).defaultPrevented, true);

			controller.handleConnectCommand(leafA.editor);
			const dock = leafA.hostEl.querySelector(".more-arrows-connect-dock");
			const statusEl = leafA.hostEl.querySelector(".more-arrows-connect-status");
			const presetsRow = leafA.hostEl.querySelector(".more-arrows-connect-presets");
			const actionsEl = leafA.hostEl.querySelector(".more-arrows-connect-actions");
			const confirmBtn = leafA.hostEl.querySelector(".more-arrows-connect-confirm");
			const cancelBtn = leafA.hostEl.querySelector(".more-arrows-connect-cancel");
			const chips = leafA.hostEl.querySelectorAll(".more-arrows-preset-chip");

			for (const container of [dock, statusEl, presetsRow, actionsEl]) {
				assert.equal(container.dispatchEvent({ type: "mousedown" }).defaultPrevented, false);
			}
			for (const button of [confirmBtn, cancelBtn, ...chips]) {
				assert.equal(button.dispatchEvent({ type: "mousedown" }).defaultPrevented, true);
			}

			// Verify matching CSS pointer-events declarations in styles.css
			const cssText = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
			const assertRuleContains = (selector, prop) => {
				const idx = cssText.indexOf(selector);
				assert.ok(idx >= 0, `Missing CSS selector ${selector}`);
				const braceOpen = cssText.indexOf("{", idx);
				const braceClose = cssText.indexOf("}", braceOpen);
				const body = cssText.slice(braceOpen + 1, braceClose);
				assert.ok(body.includes(prop), `Expected ${selector} to include "${prop}"`);
			};

			assertRuleContains(".more-arrows-connect-pill {", "pointer-events: none;");
			assertRuleContains(".more-arrows-connect-btn {", "pointer-events: auto;");
			assertRuleContains(".more-arrows-connect-dock {", "pointer-events: none;");
			assertRuleContains(".more-arrows-connect-status {", "pointer-events: none;");
			assertRuleContains(".more-arrows-connect-presets {", "pointer-events: none;");
			assertRuleContains(".more-arrows-connect-presets .more-arrows-preset-chip {", "pointer-events: auto;");
			assertRuleContains(".more-arrows-connect-actions {", "pointer-events: none;");
			assertRuleContains(".more-arrows-connect-cancel {", "pointer-events: auto;");
		});
	});

	test("handleSettingsChanged syncs updated active preset properties and empty presets [] fallback cleanly", async () => {
		await withControllerHarness({}, async ({ controller, leafA, getSettings, setSettings }) => {
			leafA.select(0, 5);
			controller.handleConnectCommand(leafA.editor);

			// Update boxColor and labelOrientation on the active preset
			const current = getSettings();
			const updatedPresets = current.presets.map((p) =>
				p.id === "main-flow"
					? { ...p, boxColor: "#22c55e", labelOrientation: "vertical" }
					: { ...p }
			);
			setSettings({ ...current, presets: updatedPresets });
			controller.handleSettingsChanged();

			const snapAfterEdit = controller.getDebugSnapshot();
			assert.equal(snapAfterEdit.style.boxColor, "#22c55e");
			assert.equal(snapAfterEdit.style.labelOrientation, "vertical");

			// Intentionally empty presets [] hides preset chips and falls back without repopulating defaults
			setSettings({ ...current, defaultArrowColor: "#f59e0b", presets: [] });
			controller.handleSettingsChanged();

			const snapEmpty = controller.getDebugSnapshot();
			assert.equal(snapEmpty.style.presetId, null);
			assert.equal(snapEmpty.style.arrowType, "straight,box");
			assert.equal(snapEmpty.style.color, "#f59e0b");

			const presetsRow = leafA.hostEl.querySelector(".more-arrows-connect-presets");
			const fallbackBadge = leafA.hostEl.querySelector(".more-arrows-connect-fallback");
			assert.equal(presetsRow.classList.contains("is-hidden"), true);
			assert.equal(fallbackBadge.classList.contains("is-hidden"), false);
			assert.deepEqual(getSettings().presets, []);
		});
	});

	test("getDiagnosticsSnapshot distinguishes native DOM selection, CM6 sync, toolbar eligibility, and interaction counters", async () => {
		await withControllerHarness({}, async ({ controller, fakeWindow, leafA, getDomHandlers }) => {
			let mockDomSelection = {
				rangeCount: 0,
				isCollapsed: true,
				anchorNode: null,
				focusNode: null,
				toString() {
					return "";
				}
			};
			const prevGetSel = globalThis.window.getSelection;
			globalThis.window.getSelection = () => mockDomSelection;
			globalThis.window.visualViewport = { width: 390, height: 600, offsetTop: 0, offsetLeft: 0 };

			try {
				// 1. Native DOM selection present, CM6 not yet updated
				mockDomSelection = {
					rangeCount: 1,
					isCollapsed: false,
					anchorNode: leafA.viewProxy.dom,
					focusNode: leafA.viewProxy.dom,
					toString() {
						return "Alpha";
					}
				};
				const stage2Gap = controller.getDiagnosticsSnapshot();
				assert.equal(stage2Gap.stage1NativeSelection.domHasSelection, true);
				assert.equal(stage2Gap.stage1NativeSelection.domTextLength, 5);
				assert.equal(stage2Gap.stage2Cm6Sync.cmEmpty, true);
				assert.equal(stage2Gap.stage2Cm6Sync.cmMatchesDomLength, false);

				// 2. CM6 synced, focused -> eligible & pill visible after debounce
				leafA.select(0, 5);
				fakeWindow.flushTimers();
				const visibleSnap = controller.getDiagnosticsSnapshot();
				assert.equal(visibleSnap.stage2Cm6Sync.cmMatchesDomLength, true);
				assert.equal(visibleSnap.stage3ToolbarEligibility.idleEligible, true);
				assert.equal(visibleSnap.stage3ToolbarEligibility.pillHidden, false);
				assert.equal(visibleSnap.stage3ToolbarEligibility.pillInVisualViewport, true);

				// 3. Focused lost / dragging counters accurately reflected in Stage 3 & Stage 4
				const handlers = getDomHandlers();
				handlers.pointerdown({ pointerType: "touch" }, leafA.viewProxy);
				const draggingSnap = controller.getDiagnosticsSnapshot();
				assert.equal(draggingSnap.stage3ToolbarEligibility.isDragging, true);
				assert.equal(draggingSnap.stage3ToolbarEligibility.idleEligible, false);
				assert.equal(draggingSnap.stage4InteractionCounters.pointerDownCount, 1);
				assert.equal(draggingSnap.stage4InteractionCounters.lastPointerType, "touch");

				handlers.pointerup({ pointerType: "touch" }, leafA.viewProxy);
				fakeWindow.flushTimers();
				leafA.viewProxy.setFocused(false);
				handlers.blur({}, leafA.viewProxy);
				const unfocusedSnap = controller.getDiagnosticsSnapshot();
				assert.equal(unfocusedSnap.stage3ToolbarEligibility.hasFocus, false);
				assert.equal(unfocusedSnap.stage3ToolbarEligibility.idleEligible, false);
				assert.equal(unfocusedSnap.stage4InteractionCounters.blurCount, 1);

				const report = formatConnectDiagnostics(unfocusedSnap);
				assert.ok(report.includes("[Stage 1: Native DOM Selection]"));
				assert.ok(report.includes("[Stage 2: CM6 Selection Sync]"));
				assert.ok(report.includes("[Stage 3: Toolbar Eligibility & Viewport]"));
				assert.ok(report.includes("[Stage 4: Interaction Counters & Session]"));
			} finally {
				globalThis.window.getSelection = prevGetSel;
			}
		});
	});

	test("P1-03 evaluateMarginBoxRecommendation recommends margin,box only for straight,box across intervening text and never silently overrides", async () => {
		const docMulti = "SourceAlpha end.\n\nIntervening paragraph line one.\n\nTargetBeta end.";
		const src = { from: 0, to: 11 };
		const tgt = { from: docMulti.indexOf("TargetBeta"), to: docMulti.indexOf("TargetBeta") + 10 };
		const straightBoxStyle = {
			presetId: "main-flow",
			presetName: "Main Flow",
			arrowType: "straight,box",
			color: "#1e90ff",
			boxColor: "#60a5fa",
			lineStyle: "solid",
			arrowhead: "default"
		};

		const rec = evaluateMarginBoxRecommendation(docMulti, src, tgt, straightBoxStyle, DEFAULT_PRESETS);
		assert.equal(rec.recommended, true);
		assert.equal(rec.interveningLines, 1);

		// Backward direction also recommends
		const recBackward = evaluateMarginBoxRecommendation(docMulti, tgt, src, straightBoxStyle, DEFAULT_PRESETS);
		assert.equal(recBackward.recommended, true);

		// Adjacent paragraphs with blank line only (0 intervening text lines) or margin/diagonal/non-box do not trigger
		const docAdjacent = "SourceAlpha.\n\nTargetBeta.";
		assert.equal(
			evaluateMarginBoxRecommendation(
				docAdjacent,
				{ from: 0, to: 11 },
				{ from: docAdjacent.indexOf("TargetBeta"), to: docAdjacent.indexOf("TargetBeta") + 10 },
				straightBoxStyle,
				DEFAULT_PRESETS
			).recommended,
			false
		);
		assert.equal(
			evaluateMarginBoxRecommendation(
				docMulti,
				src,
				tgt,
				{ ...straightBoxStyle, arrowType: "margin,box" },
				DEFAULT_PRESETS
			).recommended,
			false
		);
		assert.equal(
			evaluateMarginBoxRecommendation(
				docMulti,
				src,
				tgt,
				{ ...straightBoxStyle, arrowType: "straight" },
				DEFAULT_PRESETS
			).recommended,
			false
		);

		// Integration: ignoring hint preserves original preset; clicking [Use Margin Box] opts into margin,box
		await withControllerHarness(
			{ docA: docMulti },
			async ({ controller, fakeWindow, leafA, flushMicrotasks }) => {
				leafA.select(0, 11);
				controller.handleConnectCommand(leafA.editor);
				const tFrom = leafA.getDoc().indexOf("TargetBeta");
				leafA.select(tFrom, tFrom + 10);
				fakeWindow.flushTimers();

				const routeHint = leafA.hostEl.querySelector(".more-arrows-connect-route-hint");
				const routeHintBtn = leafA.hostEl.querySelector(".more-arrows-connect-route-hint-btn");
				const confirmBtn = leafA.hostEl.querySelector(".more-arrows-connect-confirm");
				assert.equal(routeHint.classList.contains("is-hidden"), false);

				// Ignore hint -> original straight,box preset preserved verbatim
				confirmBtn.dispatchEvent({ type: "click" });
				await flushMicrotasks();
				assert.equal(
					leafA.getDoc(),
					"{a1|#1e90ff, #60a5fa|straight,box}SourceAlpha{/a1} end.\n\nIntervening paragraph line one.\n\n{a1|box}TargetBeta{/a1} end."
				);
				assert.equal(leafA.undoOnce(), true);

				// Start again and explicitly click [Use Margin Box]
				leafA.select(0, 11);
				controller.handleConnectCommand(leafA.editor);
				const t2From = leafA.getDoc().indexOf("TargetBeta");
				leafA.select(t2From, t2From + 10);
				fakeWindow.flushTimers();
				assert.equal(routeHint.classList.contains("is-hidden"), false);

				routeHintBtn.dispatchEvent({ type: "click" });
				assert.equal(routeHint.classList.contains("is-hidden"), true);
				assert.equal(controller.getDebugSnapshot().style.arrowType, "margin,box");
				assert.equal(controller.getDebugSnapshot().style.color, "#1e90ff");

				confirmBtn.dispatchEvent({ type: "click" });
				await flushMicrotasks();
				assert.equal(
					leafA.getDoc(),
					"{a1|#1e90ff, #60a5fa|box}SourceAlpha{/a1} end.\n\nIntervening paragraph line one.\n\n{a1|box}TargetBeta{/a1} end."
				);

				const cssText = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
				const checkCss = (selector, prop) => {
					const idx = cssText.indexOf(selector);
					assert.ok(idx >= 0, `Missing selector ${selector}`);
					const open = cssText.indexOf("{", idx);
					const close = cssText.indexOf("}", open);
					assert.ok(cssText.slice(open + 1, close).includes(prop), `Expected ${selector} -> ${prop}`);
				};
				checkCss(".more-arrows-connect-route-hint {", "pointer-events: none;");
				checkCss(".more-arrows-connect-route-hint-btn {", "pointer-events: auto;");
			}
		);
	});

	test("P1-04 recovers mobile touch dragging via window/selectionchange, adjusts visualViewport bottom offset, guards tap-vs-blur race, bounds metadata diagnostics, and cleans up listeners", async () => {
		const offsetClosed = computeMobileDockBottomOffset({
			hostTop: 0,
			hostBottom: 800,
			visualViewportHeight: 800,
			visualViewportOffsetTop: 0
		});
		assert.deepEqual(offsetClosed, { bottomPx: 12, keyboardOccluded: false });

		const offsetKeyboard = computeMobileDockBottomOffset({
			hostTop: 0,
			hostBottom: 800,
			visualViewportHeight: 460,
			visualViewportOffsetTop: 0
		});
		assert.deepEqual(offsetKeyboard, { bottomPx: 352, keyboardOccluded: true });

		await withControllerHarness(
			{ isMobile: true, docA: "SensitiveSecretWord connects to AnotherPhrase." },
			async ({ controller, fakeWindow, fakeDocument, leafA, getDomHandlers, setMobile, flushMicrotasks }) => {
				const handlers = getDomHandlers();
				assert.ok(fakeWindow.listenerCount() >= 2);
				assert.ok(fakeDocument.listenerCount() >= 1);

				// 1. Mobile touch pointerdown leaves dragging=true; window pointerup clears it and reveals mobile pill
				leafA.select(0, 19);
				handlers.pointerdown({ pointerType: "touch" }, leafA.viewProxy);
				assert.equal(controller.getDiagnosticsSnapshot().stage3ToolbarEligibility.isDragging, true);

				fakeWindow.dispatchEvent({ type: "pointerup", pointerType: "touch" });
				assert.equal(controller.getDiagnosticsSnapshot().stage3ToolbarEligibility.isDragging, false);
				fakeWindow.flushTimers();

				const pill = leafA.hostEl.querySelector(".more-arrows-connect-pill");
				const pillBtn = leafA.hostEl.querySelector(".more-arrows-connect-btn");
				assert.equal(pill.classList.contains("is-hidden"), false);
				assert.equal(pill.classList.contains("is-mobile-dock"), true);

				// visualViewport keyboard occlusion updates pill inline bottom offset
				leafA.hostEl._rect = { left: 0, top: 0, width: 390, height: 800 };
				fakeWindow.visualViewport.height = 460;
				fakeWindow.visualViewport.dispatchEvent({ type: "resize" });
				assert.equal(pill.style.bottom, "352px");

				// 2. Touch handle adjustment (selectionchange) clears stuck touch drag on mobile, but NOT on desktop
				handlers.pointerdown({ pointerType: "touch" }, leafA.viewProxy);
				assert.equal(controller.getDiagnosticsSnapshot().stage3ToolbarEligibility.isDragging, true);
				setMobile(false);
				fakeDocument.dispatchEvent({ type: "selectionchange" });
				assert.equal(controller.getDiagnosticsSnapshot().stage3ToolbarEligibility.isDragging, true);
				setMobile(true);
				fakeDocument.dispatchEvent({ type: "selectionchange" });
				assert.equal(controller.getDiagnosticsSnapshot().stage3ToolbarEligibility.isDragging, false);
				fakeWindow.flushTimers();
				assert.equal(pill.classList.contains("is-hidden"), false);

				// 3. Mobile pointerdown on pillBtn + premature editor blur preserves pill until click fires
				pillBtn.dispatchEvent({ type: "pointerdown" });
				leafA.viewProxy.setFocused(false);
				handlers.blur({ relatedTarget: null }, leafA.viewProxy);
				assert.equal(pill.classList.contains("is-hidden"), false);
				pillBtn.dispatchEvent({ type: "click" });
				await flushMicrotasks();
				assert.equal(controller.getDebugSnapshot().status, "source_selected");

				// Cancel back to idle and verify desktop non-toolbar blur still hides immediately
				controller.cancel("user-cancel", false);
				setMobile(false);
				leafA.viewProxy.setFocused(true);
				leafA.select(0, 19);
				fakeWindow.flushTimers();
				assert.equal(pill.classList.contains("is-hidden"), false);
				leafA.viewProxy.setFocused(false);
				handlers.blur({ relatedTarget: null }, leafA.viewProxy);
				assert.equal(pill.classList.contains("is-hidden"), true);

				// 4. Rolling diagnostics buffer stays capped <= 12, preserves pre-blur selection snapshot, and omits note content
				for (let i = 0; i < 16; i++) {
					fakeDocument.dispatchEvent({ type: "selectionchange" });
				}
				const diag = controller.getDiagnosticsSnapshot();
				assert.equal(diag.recentEvents.length, 12);
				assert.ok(diag.lastActiveSelection !== null);
				assert.equal(diag.lastActiveSelection.stage2Cm6Sync.cmFrom, 0);
				assert.equal(diag.lastActiveSelection.stage2Cm6Sync.cmTo, 19);
				const report = formatConnectDiagnostics(diag);
				assert.ok(report.includes("[Last Non-Empty Selection Snapshot (Pre-Command-Palette)]"));
				assert.ok(report.includes("[Recent Event Timeline (last 12, metadata only)]"));
				assert.equal(report.includes("SensitiveSecretWord"), false);
				assert.equal(report.includes("AnotherPhrase"), false);

				// 5. Destroy removes all window, document, visualViewport listeners & clears timers/buffers
				controller.destroy();
				assert.equal(fakeWindow.listenerCount(), 0);
				assert.equal(fakeDocument.listenerCount(), 0);
				assert.equal(fakeWindow.visualViewport.listenerCount(), 0);
				assert.equal(fakeWindow.pendingTimerCount(), 0);
			}
		);
	});
});


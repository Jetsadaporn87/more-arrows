import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { EditorState } from "@codemirror/state";
import { history, undo, redo, undoDepth, redoDepth } from "@codemirror/commands";
import { loadTsModule } from "./helpers/loadTsModule.mjs";

const {
	allocateNextArrowId,
	analyzeDocumentArrows,
	analyzeDocumentSnapshot,
	buildConnectArrowChanges,
	buildQuickInsertArrowChanges,
	buildInsertMatchingEndChanges,
	isRangeInExcludedMarkdown,
	scanDocumentArrowTokens,
	validateConnectRange
} = await loadTsModule("src/arrowDocumentOps.ts");

const {
	AmbiguousDollarQuickFixModal,
	ArrowPickerModal,
	ConnectionManagerModal,
	MORE_ARROWS_TX_ANNOTATION,
	QuickInsertArrowModal,
	applyAtomicTextChangesWithOutcome,
	captureAuthoritativeEditorRevision,
	executeAmbiguousDollarQuickFix,
	executeDeleteArrow,
	executeEditArrow,
	insertMatchingArrowEnd
} = await loadTsModule("src/quickInsertModal.ts");
const { default: ArrowsPlugin } = await loadTsModule("src/main.ts");
const {
	ConnectionController,
	ConnectionStateMachine,
	EXTERNAL_VALIDATION_WAIT_TIMEOUT_MS,
	buildPresetsSignature,
	commitWithLiveSelection,
	computeMobileDockBottomOffset,
	createMoreArrowsMutationGuardExtension,
	deriveEffectiveOwnership,
	evaluateMarginBoxRecommendation,
	executeConnectCommit,
	executeReconnectCommit,
	formatConnectDiagnostics,
	isEditorViewEditable,
	moreArrowsMutationGuardActiveFacet,
	moreArrowsOwnershipFacet,
	presetToConnectStyle,
	resolveDefaultConnectStyle,
	sanitizeDiagnosticEventEntry,
	sanitizeDiagnosticEventMetadata,
	sanitizePointerType,
	shouldAllowMutationTransaction,
	shouldBlockGuardedBeforeInput,
	shouldBlockGuardedKeydown,
	shouldShowIdleToolbar
} = await loadTsModule("src/connectionController.ts");

const {
	collectArrowIdentifierPosData,
	getOrComputeLivePreviewScan,
	pairBoxDecorationsInDocumentOrder,
	scanLivePreviewArrowPosData
} = await loadTsModule("src/arrowsViewPlugin.ts");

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
		assert.equal(allocateNextArrowId(doc), "a4");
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
	let fakeNowMs = 10000;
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
		setTimeout(cb, ms = 0) {
			const id = nextTimerId++;
			const delay = typeof ms === "number" && Number.isFinite(ms) ? Math.max(0, ms) : 0;
			pendingTimers.set(id, { cb, delay, fireAt: fakeNowMs + delay });
			return id;
		},
		clearTimeout(id) {
			pendingTimers.delete(id);
		},
		nowMs() {
			return fakeNowMs;
		},
		advanceClockOnly(ms) {
			fakeNowMs += Math.max(0, ms);
		},
		advanceTime(ms) {
			fakeNowMs += Math.max(0, ms);
			while (true) {
				const due = Array.from(pendingTimers.entries())
					.filter(([, item]) => item.fireAt <= fakeNowMs)
					.sort((a, b) => a[1].fireAt - b[1].fireAt || a[0] - b[0]);
				if (due.length === 0) break;
				const [id, item] = due[0];
				pendingTimers.delete(id);
				item.cb();
			}
		},
		flushTimers() {
			const entries = Array.from(pendingTimers.entries());
			pendingTimers.clear();
			for (const [, item] of entries) {
				item.cb();
			}
		},
		pendingTimerCount() {
			return pendingTimers.size;
		},
		pendingTimerDelays() {
			return Array.from(pendingTimers.values()).map((t) => t.delay);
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
		const openLeaves = [];
		let leafA = null;
		let leafB = null;
		let activeLeaf = null;
		let updateListenerFn = null;
		let domHandlers = null;
		let keyBindings = [];
		const cmRealExtensions = [];
		const onModeChangedHooks = [];

		let mockVaultFiles = new Map();
		let vaultReadHandler = null;
		let vaultLookupOverride = null;
		const app = {
			workspace: {
				getActiveViewOfType() {
					return activeLeaf?.markdownView ?? null;
				},
				iterateAllLeaves(cb) {
					for (const item of openLeaves) {
						cb({ view: item.markdownView });
					}
				}
			},
			vault: {
				getAbstractFileByPath(p) {
					if (vaultLookupOverride) {
						return vaultLookupOverride(p);
					}
					return mockVaultFiles.has(p) ? { path: p } : null;
				},
				cachedRead(file) {
					if (vaultReadHandler) {
						return vaultReadHandler(file);
					}
					return Promise.resolve(mockVaultFiles.get(file.path) ?? "");
				}
			}
		};

		const controller = new ConnectionController(
			app,
			() => settings,
			(info) => {
				insertedArrows.push(info);
			},
			{
				onInteractionModeChanged: () => {
					for (const fnHook of onModeChangedHooks) fnHook();
				},
				externalValidationNowMs: () => fakeNowMs,
				...(options?.controllerCallbacks ?? {})
			}
		);

		for (const ext of controller.getEditorExtensions()) {
			if (ext?.__maExt === "updateListener") updateListenerFn = ext.listener;
			else if (ext?.__maExt === "domEventHandlers") domHandlers = ext.handlers;
			else if (ext?.__maExt === "keymap") keyBindings = ext.bindings;
			cmRealExtensions.push(ext);
		}

		const makeLeafHarness = (leafId, filePath, docText, leafOpts = {}) => {
			const hostEl = new FakeElement("div");
			hostEl._isRoot = true;
			hostEl.className = "markdown-source-view mod-cm6";
			hostEl._rect = { left: 0, top: 0, width: 700, height: 500 };

			const cmDomEl = new FakeElement("div");
			cmDomEl.className = "cm-editor";
			hostEl.appendChild(cmDomEl);

			const hostEditableExt =
				leafOpts.hostEditableExt ? [leafOpts.hostEditableExt] : [];

			const buildCmState = (initial) =>
				EditorState.create({
					doc: initial,
					extensions: [history(), ...hostEditableExt, ...cmRealExtensions]
				});

			let livePreview = options?.livePreview ?? true;
			let mode = options?.mode ?? "source";
			let focused = true;
			let dispatchOverride = null;
			const highlightEffects = [];

			const makeViewProxy = (initialDoc) => {
				let viewCmState = buildCmState(initialDoc);
				let stateMissing = false;
				let stateDocThrowMessage = null;
				const proxy = {
					dom: cmDomEl,
					get hasFocus() {
						return focused;
					},
					setFocused(v) {
						focused = Boolean(v);
					},
					setStateMissing(v) {
						stateMissing = Boolean(v);
					},
					setStateDocThrow(msg) {
						stateDocThrowMessage = msg;
					},
					getCmState() {
						return viewCmState;
					},
					setCmState(next) {
						viewCmState = next;
					},
					get state() {
						if (stateMissing) return null;
						return {
							get doc() {
								if (stateDocThrowMessage) {
									throw new Error(stateDocThrowMessage);
								}
								return viewCmState.doc;
							},
							get selection() {
								return viewCmState.selection;
							},
							get config() {
								return viewCmState.config;
							},
							get readOnly() {
								return viewCmState.readOnly;
							},
							facet(f) {
								return viewCmState.facet(f);
							},
							field(f, missing) {
								if (f && typeof f === "object" && "id" in f) {
									return viewCmState.field(f, missing);
								}
								return livePreview;
							}
						};
					},
					coordsAtPos(_pos) {
						return { left: 120, right: 200, top: 140, bottom: 160 };
					},
					dispatch(spec) {
						const runDefaultDispatch = (targetSpec = spec) => {
							const realEffects = [];
							if (targetSpec?.effects !== undefined) {
								const effList = Array.isArray(targetSpec.effects)
									? targetSpec.effects
									: [targetSpec.effects];
								for (const eff of effList) {
									if (eff && typeof eff === "object" && typeof eff.is === "function") {
										realEffects.push(eff);
									}
									if (
										eff &&
										typeof eff === "object" &&
										"value" in eff &&
										!(eff.value && typeof eff.value === "object" && "compartment" in eff.value)
									) {
										highlightEffects.push(eff.value);
									}
								}
							}
							const hasStateChange =
								targetSpec?.changes !== undefined ||
								targetSpec?.selection !== undefined ||
								targetSpec?.annotations !== undefined ||
								realEffects.length > 0;
							if (hasStateChange) {
								const tr = viewCmState.update({
									...(targetSpec.changes !== undefined ? { changes: targetSpec.changes } : {}),
									...(targetSpec.selection !== undefined ? { selection: targetSpec.selection } : {}),
									...(realEffects.length > 0 ? { effects: realEffects } : {}),
									...(targetSpec.annotations !== undefined
										? { annotations: targetSpec.annotations }
										: {}),
									...(targetSpec.userEvent !== undefined
										? { userEvent: targetSpec.userEvent }
										: {})
								});
								viewCmState = tr.state;
								if ((tr.docChanged || tr.selection) && updateListenerFn) {
									updateListenerFn({
										view: proxy,
										state: proxy.state,
										docChanged: tr.docChanged,
										selectionSet: Boolean(targetSpec.selection !== undefined || tr.selection),
										changes: tr.changes,
										viewportChanged: false,
										geometryChanged: false
									});
								}
							}
						};
						if (dispatchOverride) {
							return dispatchOverride(spec, runDefaultDispatch, proxy);
						}
						return runDefaultDispatch(spec);
					}
				};
				return proxy;
			};

			let currentViewProxy = makeViewProxy(docText);
			let staleWrapperValue = null;

			const editor = {
				get cm() {
					return currentViewProxy;
				},
				getValue() {
					if (staleWrapperValue !== null) {
						return staleWrapperValue;
					}
					return currentViewProxy.getCmState().doc.toString();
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
				get viewProxy() {
					return currentViewProxy;
				},
				editor,
				markdownView,
				highlightEffects,
				getDoc: () => currentViewProxy.getCmState().doc.toString(),
				getCmState: () => currentViewProxy.getCmState(),
				select(from, to, userEvent = "select.pointer") {
					currentViewProxy.dispatch({ selection: { anchor: from, head: to }, userEvent });
				},
				edit(changes, userEvent, annotations) {
					currentViewProxy.dispatch({ changes, userEvent, annotations });
				},
				undoOnce() {
					return undo({
						state: currentViewProxy.getCmState(),
						dispatch(tr) {
							currentViewProxy.setCmState(tr.state);
							if ((tr.docChanged || tr.selection) && updateListenerFn) {
								updateListenerFn({
									view: currentViewProxy,
									state: currentViewProxy.state,
									docChanged: tr.docChanged,
									selectionSet: Boolean(tr.selection),
									changes: tr.changes,
									viewportChanged: false,
									geometryChanged: false
								});
							}
						}
					});
				},
				redoOnce() {
					return redo({
						state: currentViewProxy.getCmState(),
						dispatch(tr) {
							currentViewProxy.setCmState(tr.state);
							if ((tr.docChanged || tr.selection) && updateListenerFn) {
								updateListenerFn({
									view: currentViewProxy,
									state: currentViewProxy.state,
									docChanged: tr.docChanged,
									selectionSet: Boolean(tr.selection),
									changes: tr.changes,
									viewportChanged: false,
									geometryChanged: false
								});
							}
						}
					});
				},
				replaceEditorView() {
					const oldView = currentViewProxy;
					currentViewProxy = makeViewProxy(oldView.getCmState().doc.toString());
					return { oldView, newView: currentViewProxy };
				},
				setFilePath(nextPath) {
					markdownView.file = nextPath ? { path: nextPath } : null;
				},
				setStaleWrapperValue(val) {
					staleWrapperValue = val;
				},
				setDispatchBehavior(fn) {
					dispatchOverride = fn;
				},
				swapEditorViewWithoutLifecycle(nextProxy) {
					currentViewProxy = nextProxy;
				},
				rebuildWithoutCompartment() {
					const doc = currentViewProxy.getCmState().doc.toString();
					const plainState = EditorState.create({
						doc,
						extensions: [history(), ...hostEditableExt]
					});
					currentViewProxy.setCmState(plainState);
				},
				setDisconnected(disconnected) {
					if (disconnected) {
						cmDomEl.remove();
					} else if (!cmDomEl.parentElement) {
						hostEl.appendChild(cmDomEl);
					}
				}
			};
		};

		leafA = makeLeafHarness("leaf-a", "NoteA.md", options?.docA ?? "Alpha connects to Beta end.", {
			hostEditableExt: options?.hostEditableExtA
		});
		leafB = makeLeafHarness(
			"leaf-b",
			options?.sameDocForB ? "NoteA.md" : "NoteB.md",
			options?.docB ?? "OtherGamma and OtherDelta.",
			{ hostEditableExt: options?.hostEditableExtB }
		);
		openLeaves.push(leafA, leafB);
		activeLeaf = leafA;

		await fn({
			controller,
			fakeWindow,
			fakeDocument,
			leafA,
			leafB,
			openLeaves,
			makeLeafHarness,
			setVaultFile(p, content) {
				if (content === null) mockVaultFiles.delete(p);
				else mockVaultFiles.set(p, content);
			},
			setVaultReadHandler(fn) {
				vaultReadHandler = fn;
			},
			setVaultLookupOverride(fn) {
				vaultLookupOverride = fn;
			},
			onModeChangedHooks,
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

	test("MA-T01 idle annotation buttons ignore stale selections and stay inactive during Connect", async () => {
		const hits = [];
		await withControllerHarness({ docA: "Alpha then Beta", controllerCallbacks: { onAnnotate: (_, view, kind) => hits.push(kind) } },
			async ({ leafA, fakeWindow }) => {
				leafA.select(0,5);
				fakeWindow.flushTimers();
				const click = cls => leafA.hostEl.querySelector("." + cls).dispatchEvent({ type: "click" });
				click("more-arrows-annotation-box");
				click("more-arrows-annotation-brace");
				leafA.select(11,15);
				click("more-arrows-annotation-box");
				fakeWindow.flushTimers();
				click("more-arrows-connect-btn");
				click("more-arrows-annotation-brace");
				assert.deepEqual(hits, ["box","brace"]);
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
				assert.equal(chips[0].getAttribute("aria-expanded"), "false");
				chips[0].dispatchEvent({ type: "click" });
				assert.equal(chips[0].getAttribute("aria-expanded"), "true");
				chips[1].dispatchEvent({ type: "click" });
				assert.equal(chips[1].getAttribute("aria-expanded"), "false");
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
				const next = leafA.getDoc().indexOf("OldTarget");
				leafA.select(next, next + 9);
				fakeWindow.flushTimers();
				await flushMicrotasks();
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(dock.classList.contains("is-hidden"), true);
				assert.equal(pill.classList.contains("is-hidden"), false);
				assert.ok(leafA.hostEl.querySelector(".more-arrows-box-btn"));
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

	test("Phase 2 Hybrid Selection, Multi-Target Move Ordinal Re-Resolution, Guardrails #1-#3, and Two-Layer Diagnostics", async () => {
		const initialMulti =
			"Source {g1|#1e90ff|box}Main{/g1} -> {g1|box}First{/g1} -> {g1|box}Second{/g1} -> MoveSpot and Empty {eb1|#f59e0b|box}{/eb1} end.";
		await withControllerHarness(
			{ docA: initialMulti },
			async ({ controller, fakeWindow, leafA }) => {
				const menus = globalThis.__maTestMenus;
				menus.length = 0;

				// 0. Normal Mode rejects overlay path & dot selection without hijacking editing
				controller.handleOverlaySelection(
					[{ arrowId: "g1", branchIndex: 0 }],
					120,
					180,
					leafA.markdownView
				);
				controller.handleDotSelect(
					{ arrowId: "g1", role: "end", branchOrdinal: 0, clientX: 40, clientY: 40 },
					leafA.markdownView
				);
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(menus.length, 0);

				// Enter Connection Mode -> overlay path & dot selection enabled
				controller.setConnectionMode(leafA.markdownView, true);

				// 1. Overlapping path click opens native Menu disambiguation; clicking picks branch
				controller.handleOverlaySelection(
					[
						{ arrowId: "g1", branchIndex: 0 },
						{ arrowId: "g1", branchIndex: 1 }
					],
					120,
					180,
					leafA.markdownView
				);
				assert.equal(menus.length, 1);
				assert.equal(menus[0].items.length, 2);
				menus[0].items[1].trigger();
				assert.equal(controller.getDebugSnapshot().status, "selected");
				assert.equal(controller.getDebugSnapshot().selectedArrowId, "g1");
				assert.equal(controller.getDebugSnapshot().selectedBranchOrdinal, 1);

				// 2. D01 Dot select selects shared start (branchOrdinal=null), Jump cycles safely
				controller.handleDotSelect(
					{
						arrowId: "g1",
						role: "start",
						branchOrdinal: null,
						clientX: 40,
						clientY: 40
					},
					leafA.markdownView
				);
				assert.equal(controller.getDebugSnapshot().selectedArrowId, "g1");
				assert.equal(controller.getDebugSnapshot().selectedBranchOrdinal, null);

				// Guardrail #3: with branchOrdinal === null on N=2, Move Target opens explicit Menu instead of guessing
				menus.length = 0;
				controller.handleMoveTargetSelected();
				assert.equal(menus.length, 1);
				assert.equal(menus[0].items.length, 2);

				// Guardrail #3 for Delete when branchOrdinal === null on N=2: 2 branch items + sep + Delete Entire Group
				menus.length = 0;
				controller.handleDeleteSelected();
				assert.equal(menus.length, 1);
				assert.equal(menus[0].items.filter((i) => !i.isSeparator).length, 3);

				// Jump cycles Source -> Targets while remaining in selected
				controller.handleJumpSelected();
				assert.equal(controller.getDebugSnapshot().status, "selected");

				// 3. Guardrail #1: Move Target 2 ("Beta") ABOVE Target 1 ("Alpha") re-resolves branchOrdinal from 1 -> 0!
				controller.clearSelectionState();
				const docReorder =
					"Src {r1|#1e90ff|box}Hub{/r1} -> MoveHere -> {r1|box}Alpha{/r1} -> {r1|box}Beta{/r1}.";
				leafA.edit({ from: 0, to: leafA.getDoc().length, insert: docReorder });
				controller.selectConnectionInView(leafA.markdownView, "r1", 1); // Beta = ordinal 1
				controller.handleMoveTargetSelected();
				assert.equal(controller.getDebugSnapshot().status, "reconnecting");

				// Valid outside edit during reconnecting remaps branchRef & relocatedTokens cleanly
				leafA.edit({ from: 0, to: 0, insert: "Lead " });
				assert.equal(controller.getDebugSnapshot().status, "reconnecting");

				const curText = leafA.getDoc();
				const moveFrom = curText.indexOf("MoveHere");
				leafA.select(moveFrom, moveFrom + 8);
				fakeWindow.flushTimers();

				const confirmBtn = leafA.hostEl.querySelector(".more-arrows-connect-confirm");
				confirmBtn.dispatchEvent({ type: "click" });
				const postSnap = controller.getDebugSnapshot();
				assert.equal(postSnap.status, "idle");
				const connectDock = leafA.hostEl.querySelector(".more-arrows-connect-dock");
			assert.equal(!connectDock || connectDock.classList.contains("is-hidden"), true);
				assert.equal(
					leafA.getDoc(),
					"Lead Src {r1|#1e90ff|box}Hub{/r1} -> {r1|box}MoveHere{/r1} -> {r1|box}Alpha{/r1} -> Beta."
				);

				// Direct executeReconnectCommit still re-resolves & returns new target ordinal 0 (Guardrail #1)
				const directMachine = new ConnectionStateMachine();
				const startedDirect = directMachine.startReconnect({
					documentId: "NoteA.md",
					docText: leafA.getDoc(),
					arrowId: "r1",
					role: "target",
					branchOrdinal: 1,
					isLivePreview: true,
					originMode: "connection"
				});
				assert.equal(startedDirect.ok, true);
				const betaFrom = leafA.getDoc().indexOf("Beta");
				const destFrom = leafA.getDoc().indexOf("Alpha");
				const directRes = executeReconnectCommit(directMachine, leafA.editor, {
					documentId: "NoteA.md",
					docText: leafA.getDoc(),
					isLivePreview: true,
					targetFrom: betaFrom,
					targetTo: betaFrom + 4
				});
				assert.equal(directRes.ok, true);
				assert.equal(directRes.resolvedBranchOrdinal, 1);
				assert.equal(directMachine.getState().status, "idle");
				assert.equal(destFrom > 0, true);

				// Editing stationary tag token during reconnecting cancels cleanly without mutating
				controller.selectConnectionInView(leafA.markdownView, "r1", 0);
				controller.handleMoveSourceSelected();
				assert.equal(controller.getDebugSnapshot().status, "reconnecting");
				const tagIdx = leafA.getDoc().indexOf("{r1|box}") + 1;
				leafA.edit({ from: tagIdx, to: tagIdx + 1, insert: "X" });
				assert.equal(controller.getDebugSnapshot().status, "idle");

				// 4. Two-Layer Diagnostics: scanner cache reuse & 0-rescan empty-box cursor enter/leave
				const docEmpty = "Text {emp|#1e90ff|box}{/emp} after.";
				leafA.edit({ from: 0, to: leafA.getDoc().length, insert: docEmpty });
				// Simulate ArrowsViewPlugin scanning on docChanged before debounced diagnostics runs
				scanLivePreviewArrowPosData(leafA.viewProxy.state);
				const runsBefore = controller.getDiagnosticsTelemetry().scanFullRuns;
				const reuseBefore = controller.getDiagnosticsTelemetry().scanReuseHits;

				fakeWindow.flushTimers();
				const visibleOutside = controller.getVisibleDiagnosticsReport();
				assert.equal(
					visibleOutside.some((d) => d.code === "empty-box"),
					true
				);
				assert.equal(controller.getDiagnosticsTelemetry().scanReuseHits, reuseBefore + 1);
				assert.equal(controller.getDiagnosticsTelemetry().scanFullRuns, runsBefore);

				// Cursor moves INSIDE empty box -> Layer 2 suppresses empty-box with ZERO extra rescans
				const innerPos = docEmpty.indexOf("{/emp}");
				leafA.select(innerPos, innerPos);
				assert.equal(
					controller.getVisibleDiagnosticsReport().some((d) => d.code === "empty-box"),
					false
				);
				assert.equal(controller.getDiagnosticsTelemetry().scanReuseHits, reuseBefore + 1);
				assert.equal(controller.getDiagnosticsTelemetry().scanFullRuns, runsBefore);
			}
		);
	});

	test("Guardrail #6: Leaf header action button never duplicates across workspace events or settings toggles and cleans up on onunload", () => {
		const makeHeaderView = (id) => {
			const view = {
				__isMarkdownView: true,
				file: { path: `${id}.md` },
				leaf: { id },
				buttons: [],
				addAction(_icon, title, cb) {
					const btn = {
						ariaLabel: title,
						title,
						cb,
						isConnected: true,
						classes: new Set(),
						attrs: {},
						classList: {
							add(c) { btn.classes.add(c); },
							toggle(c, f) { if (f) btn.classes.add(c); else btn.classes.delete(c); }
						},
						setAttribute(k, v) { btn.attrs[k] = v; },
						removeAttribute(k) { delete btn.attrs[k]; },
						remove() {
							btn.isConnected = false;
							view.buttons = view.buttons.filter((b) => b !== btn);
						}
					};
					view.buttons.push(btn);
					return btn;
				}
			};
			return view;
		};

		const view1 = makeHeaderView("One");
		const view2 = makeHeaderView("Two");
		const modes = new Map([[view1, "normal"], [view2, "normal"]]);
		const plugin = Object.create(ArrowsPlugin.prototype);
		plugin.settings = { showHeaderManagerButton: true };
		plugin.modeToggleButtons = new Map();
		plugin.headerActionButtons = new Map();
		plugin.latestVisibleDiagnostics = [];
		plugin.connectionController = {
			getInteractionMode: (v) => modes.get(v) ?? "normal",
			toggleConnectionMode: (v) => {
				const next = modes.get(v) === "connection" ? "normal" : "connection";
				modes.set(v, next);
				plugin.refreshHeaderModeToggles();
				return next;
			},
			destroy() {}
		};
		plugin.app = {
			workspace: {
				iterateAllLeaves(cb) {
					cb({ view: view1 });
					cb({ view: view2 });
				},
				getActiveViewOfType() {
					return view1;
				}
			}
		};

		// Repeated refreshes across leaf changes/mode switches never add duplicate buttons (D-M1: H1)
		plugin.refreshHeaderModeToggles();
		plugin.refreshHeaderModeToggles();
		plugin.refreshHeaderManagerActions();
		plugin.refreshHeaderManagerActions();
		assert.equal(view1.buttons.length, 2);
		assert.equal(view2.buttons.length, 2);
		assert.equal(view1.buttons[0].classes.has("more-arrows-mode-toggle"), true);
		assert.equal(view1.buttons[0].attrs["aria-pressed"], "false");
		assert.equal(view1.buttons[1].classes.has("more-arrows-header-action"), true);

		// Toggling view1 mode updates ONLY view1 toggle active state without affecting view2
		view1.buttons[0].cb();
		assert.equal(view1.buttons[0].classes.has("is-active"), true);
		assert.equal(view1.buttons[0].attrs["aria-pressed"], "true");
		assert.equal(view2.buttons[0].classes.has("is-active"), false);

		// Diagnostics update modifies warning state in place even if mode button stays off, preserving access
		plugin.latestVisibleDiagnostics = [{ id: "d1" }, { id: "d2" }];
		plugin.updatePassiveDiagnosticsIndicators();
		assert.equal(view1.buttons.length, 2);
		assert.equal(view1.buttons[1].classes.has("is-warning"), true);
		assert.equal(view1.buttons[1].attrs["data-issue-count"], "2");

		// Toggle showHeaderManagerButton off removes ONLY manager action; mode toggle remains; toggle back restores 2
		plugin.settings.showHeaderManagerButton = false;
		plugin.refreshHeaderManagerActions();
		assert.equal(view1.buttons.length, 1);
		assert.equal(view1.buttons[0].classes.has("more-arrows-mode-toggle"), true);
		assert.equal(view2.buttons.length, 1);

		plugin.settings.showHeaderManagerButton = true;
		plugin.refreshHeaderManagerActions();
		assert.equal(view1.buttons.length, 2);
		assert.equal(view2.buttons.length, 2);

		// onunload removes all mode toggle AND header action buttons cleanly
		plugin.onunload();
		assert.equal(view1.buttons.length, 0);
		assert.equal(view2.buttons.length, 0);
	});

	test("Phase 2 mobile dock uses measured visible chrome edges without double-counting safe areas", async () => {
		const offset = (hostBottom, viewportHeight, obstructionTops, viewportTop = 0) =>
			computeMobileDockBottomOffset({ hostTop: 0, hostBottom, visualViewportHeight: viewportHeight,
				visualViewportOffsetTop: viewportTop, obstructionTops });
		assert.deepEqual(offset(800, 460, [420]), {
			bottomPx: 388,
			cssBottom: "388px",
			keyboardOccluded: true,
			fallbackSource: "keyboard_viewport"
		});
		assert.deepEqual(offset(800, 800, [740]), {
			bottomPx: 70,
			cssBottom: "70px",
			keyboardOccluded: false,
			fallbackSource: "measured_chrome"
		});
		assert.deepEqual(offset(740, 800, [740]), {
			bottomPx: 10,
			cssBottom: "10px",
			keyboardOccluded: false,
			fallbackSource: "host_above_chrome"
		});
		assert.deepEqual(offset(800, 430, [430, 780], 30), {
			bottomPx: 378,
			cssBottom: "378px",
			keyboardOccluded: true,
			fallbackSource: "keyboard_viewport"
		});
		assert.deepEqual(offset(800, 800, [740, 760]), {
			bottomPx: 70,
			cssBottom: "70px",
			keyboardOccluded: false,
			fallbackSource: "measured_chrome"
		});

		await withControllerHarness({ isMobile: true, docA: "Alpha {a1|#ff0000} connects Beta {a1} and Gamma." },
			async ({ controller, fakeWindow, fakeDocument, leafA }) => {
				const toolbar = new FakeElement();
				const navbar = new FakeElement();
				const otherPane = new FakeElement();
				toolbar._rect = { left: 0, top: 420, width: 390, height: 40 };
				navbar._rect = { left: 0, top: 740, width: 390, height: 60 };
				otherPane._rect = { left: 500, top: 100, width: 300, height: 40 };
				fakeDocument.querySelectorAll = () => [toolbar, navbar, otherPane];
				fakeWindow.getComputedStyle = (el) => ({ display: el.style.display ?? "block", visibility: "visible", opacity: "1" });
				leafA.hostEl._rect = { left: 0, top: 0, width: 390, height: 800 };
				fakeWindow.visualViewport.height = 460;
				assert.equal(controller.selectConnectionInView(leafA.markdownView, "a1", 0), true);
				const dock = leafA.hostEl.querySelector(".more-arrows-connect-dock");
				const actions = leafA.hostEl.querySelector(".more-arrows-connect-actions");
				assert.equal(dock.style.bottom, "388px");
				assert.equal(actions.classList.contains("is-hidden"), true);
				// A hidden editor toolbar must not create an extra gap with keyboard closed.
				toolbar.style.display = "none";
				fakeWindow.visualViewport.height = 800;
				fakeWindow.visualViewport.dispatchEvent({ type: "resize" });
				assert.equal(dock.style.bottom, "70px");
				// If the host already ends at the navbar, don't subtract navbar height twice.
				leafA.hostEl._rect.height = 740;
				fakeWindow.dispatchEvent({ type: "resize" });
				assert.equal(dock.style.bottom, "10px");
				// Reconnect must restore the mutation controls after leaving selected mode.
				controller.handleMoveTargetSelected();
				assert.equal(actions.classList.contains("is-hidden"), false);
				assert.equal(leafA.hostEl.querySelector(".more-arrows-connect-confirm").textContent, "Confirm Reconnect");
				controller.cancel("user-cancel", false);

				// Reading View uses the same positioning and only the read-only actions.
				const readingHost = new FakeElement();
				readingHost._isRoot = true;
				readingHost.className = "markdown-reading-view";
				readingHost._rect = { left: 0, top: 0, width: 390, height: 800 };
				const container = new FakeElement();
				container.appendChild(readingHost);
				container._isRoot = true;
				leafA.markdownView.containerEl = container;
				leafA.markdownView.setMode("preview", false);
				assert.equal(controller.selectConnectionInView(leafA.markdownView, "a1", 0), true);
				const readDock = readingHost.querySelector(".more-arrows-connect-dock");
				assert.equal(readDock.style.bottom, "70px");
				assert.equal(readDock.classList.contains("is-reading-selection"), false);
				assert.equal(readingHost.querySelector(".more-arrows-connect-actions").classList.contains("is-hidden"), true);
				const visible = readingHost.querySelectorAll(".more-arrows-selected-btn")
					.filter((el) => !el.classList.contains("is-hidden")).map((el) => el.textContent);
				assert.deepEqual(visible, ["Jump ↔", "Manage", "×"]);
				const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
				assert.match(css, /\.more-arrows-connect-actions\.is-hidden\s*\{\s*display:\s*none\s*!important/);
				assert.equal(css.includes("is-reading-selection"), false);
				assert.match(css, /\.more-arrows-connection-mode\s+\.more-arrows-svg\s+\.more-arrows-hitbox/);
				assert.match(css, /body\.is-mobile\s+\.more-arrows-connection-mode\s+\.more-arrows-svg\s+\.more-arrows-hitbox/);
				assert.match(css, /\.more-arrows-mode-toggle\.is-active/);
				controller.destroy();
				assert.equal(fakeWindow.listenerCount(), 0);
				assert.equal(fakeWindow.visualViewport.listenerCount(), 0);
			});
	});

	test("P1-04 recovers mobile touch dragging via window/selectionchange, adjusts visualViewport bottom offset, guards tap-vs-blur race, bounds metadata diagnostics, and cleans up listeners", async () => {
		const offsetClosed = computeMobileDockBottomOffset({
			hostTop: 0,
			hostBottom: 800,
			visualViewportHeight: 800,
			visualViewportOffsetTop: 0
		});
		assert.deepEqual(offsetClosed, {
			bottomPx: null,
			cssBottom:
				"calc(10px + var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)) + var(--mobile-navbar-height, var(--navbar-height, 56px)))",
			keyboardOccluded: false,
			fallbackSource: "css_fallback"
		});

		const offsetKeyboard = computeMobileDockBottomOffset({
			hostTop: 0,
			hostBottom: 800,
			visualViewportHeight: 460,
			visualViewportOffsetTop: 0
		});
		assert.deepEqual(offsetKeyboard, {
			bottomPx: 348,
			cssBottom: "348px",
			keyboardOccluded: true,
			fallbackSource: "keyboard_viewport"
		});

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
				assert.equal(pill.style.bottom, "348px");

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

describe("Stage A: Explicit Interaction Ownership, Mutation Guard & Context-Aware Transitions (S01-S05, CM-R02, CM-R03)", () => {
	test("S01 & S03: Reversible Compartment ownership isolates leaves on the same note, preserves pre-existing editable=false host override, and avoids CM6 readOnly", async () => {
		const { Prec: RealPrec } = await import("@codemirror/state");
		const hostLockedExt = RealPrec.high(globalThis.__maStubEditorView.editable.of(false));

		await withControllerHarness(
			{
				sameDocForB: true,
				docA: "SourceWord to TargetWord end.",
				docB: "SourceWord to TargetWord end.",
				hostEditableExtB: hostLockedExt
			},
			async ({ controller, leafA, leafB }) => {
				// Leaf A starts normal & editable; Leaf B starts host-locked (editable=false)
				assert.equal(controller.getInteractionMode(leafA.markdownView), "normal");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");
				assert.equal(isEditorViewEditable(leafA.viewProxy), true);
				assert.equal(isEditorViewEditable(leafB.viewProxy), false);
				assert.equal(leafA.viewProxy.state.readOnly, false);

				// Entering Connection Mode on Leaf A restricts ONLY Leaf A without altering CM6 readOnly
				assert.equal(controller.toggleConnectionMode(leafA.markdownView), "connection");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "connection_browse");
				assert.equal(isEditorViewEditable(leafA.viewProxy), false);
				assert.equal(leafA.viewProxy.state.readOnly, false);
				assert.equal(leafA.hostEl.classList.contains("more-arrows-connection-mode"), true);

				// Leaf B on the exact same file path remains untouched in normal mode
				assert.equal(controller.getInteractionMode(leafB.markdownView), "normal");
				assert.equal(controller.getEffectiveOwnership(leafB.markdownView), "normal");
				assert.equal(leafB.hostEl.classList.contains("more-arrows-connection-mode"), false);

				// Toggling Connection Mode on host-locked Leaf B then exiting MUST preserve host editable=false!
				controller.setConnectionMode(leafB.markdownView, true);
				assert.equal(isEditorViewEditable(leafB.viewProxy), false);
				controller.setConnectionMode(leafB.markdownView, false);
				assert.equal(controller.getEffectiveOwnership(leafB.markdownView), "normal");
				assert.equal(isEditorViewEditable(leafB.viewProxy), false);

				// Exiting Leaf A restores editable=true cleanly via compartment removal
				controller.setConnectionMode(leafA.markdownView, false);
				assert.equal(isEditorViewEditable(leafA.viewProxy), true);
				assert.equal(leafA.hostEl.classList.contains("more-arrows-connection-mode"), false);
			}
		);
	});

	test("S02: Mutation guard blocks typing, deletion, paste, cut, drop, and IME composition while allowing native selection, MoreArrows atomic tx, undo/redo, and unrelated plugin tx", async () => {
		const initial = "Alpha {a1|#1e90ff|box}Source{/a1} and {a1|box}Target{/a1} -> Dest end.";
		await withControllerHarness(
			{ docA: initial },
			async ({ controller, leafA, fakeWindow }) => {
				// Enter Connection Mode -> Select -> Enter Anchor Selection via Move Target
				controller.setConnectionMode(leafA.markdownView, true);
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "connection_browse");
				controller.selectConnectionInView(leafA.markdownView, "a1", 0);
				controller.handleMoveTargetSelected();
				assert.equal(controller.getDebugSnapshot().status, "reconnecting");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "anchor_select");
				assert.equal(isEditorViewEditable(leafA.viewProxy), true);
				assert.equal(leafA.hostEl.classList.contains("more-arrows-anchor-select"), true);

				// 1. User editing transactions MUST be blocked by transactionFilter in anchor_select
				const docBefore = leafA.getDoc();
				leafA.edit({ from: 0, to: 5, insert: "Typed" }, "input.type");
				leafA.edit({ from: 0, to: 5, insert: "ไทย" }, "input.type.compose");
				leafA.edit({ from: 0, to: 1, insert: "" }, "delete.backward");
				leafA.edit({ from: 0, to: 2, insert: "Pasted" }, "input.paste");
				leafA.edit({ from: 0, to: 2, insert: "" }, "delete.cut");
				leafA.edit({ from: 0, to: 2, insert: "Dropped" }, "input.drop");
				leafA.edit({ from: 0, to: 1, insert: "" }, "move.drop");
				assert.equal(leafA.getDoc(), docBefore);

				// 2. Native DOM text selection MUST still succeed cleanly
				const destFrom = docBefore.indexOf("Dest");
				leafA.select(destFrom, destFrom + 4, "select.pointer");
				assert.equal(leafA.viewProxy.state.selection.main.from, destFrom);
				assert.equal(leafA.viewProxy.state.selection.main.to, destFrom + 4);
				fakeWindow.flushTimers();

				// 3. Direct DOM/keydown/beforeinput helpers block mutations while allowing undo/redo/navigation
				assert.equal(shouldBlockGuardedBeforeInput("insertText"), true);
				assert.equal(shouldBlockGuardedBeforeInput("insertCompositionText"), true);
				assert.equal(shouldBlockGuardedBeforeInput("insertFromPaste"), true);
				assert.equal(shouldBlockGuardedBeforeInput("deleteContentBackward"), true);
				assert.equal(shouldBlockGuardedBeforeInput("deleteByCut"), true);
				assert.equal(shouldBlockGuardedBeforeInput("historyUndo"), false);
				assert.equal(shouldBlockGuardedBeforeInput("historyRedo"), false);

				assert.equal(shouldBlockGuardedKeydown({ key: "a" }), true);
				assert.equal(shouldBlockGuardedKeydown({ key: "Backspace" }), true);
				assert.equal(shouldBlockGuardedKeydown({ key: "Delete" }), true);
				assert.equal(shouldBlockGuardedKeydown({ key: "Enter" }), true);
				assert.equal(shouldBlockGuardedKeydown({ key: "v", metaKey: true }), true);
				assert.equal(shouldBlockGuardedKeydown({ key: "x", ctrlKey: true }), true);
				assert.equal(shouldBlockGuardedKeydown({ isComposing: true, key: "Process" }), true);
				assert.equal(shouldBlockGuardedKeydown({ key: "z", metaKey: true }), false);
				assert.equal(shouldBlockGuardedKeydown({ key: "c", metaKey: true }), false);
				assert.equal(shouldBlockGuardedKeydown({ key: "ArrowRight" }), false);
				assert.equal(shouldBlockGuardedKeydown({ key: "Escape" }), false);

				const guardExts = createMoreArrowsMutationGuardExtension(() => true);
				const handlerExt = guardExts.find((e) => e?.__maExt === "domEventHandlers");
				assert.ok(handlerExt?.handlers);
				let pd = false;
				const dummyEv = (extra = {}) => ({ ...extra, preventDefault() { pd = true; } });
				pd = false;
				assert.equal(handlerExt.handlers.paste(dummyEv(), leafA.viewProxy), true);
				assert.equal(pd, true);
				pd = false;
				assert.equal(handlerExt.handlers.cut(dummyEv(), leafA.viewProxy), true);
				assert.equal(pd, true);
				pd = false;
				assert.equal(handlerExt.handlers.drop(dummyEv(), leafA.viewProxy), true);
				assert.equal(pd, true);

				// 4. MoreArrows atomic commit succeeds, dismisses dock, and returns to Connection Browse
				const confirmBtn = leafA.hostEl.querySelector(".more-arrows-connect-confirm");
				confirmBtn.dispatchEvent({ type: "click" });
				assert.equal(
					leafA.getDoc(),
					"Alpha {a1|#1e90ff|box}Source{/a1} and Target -> {a1|box}Dest{/a1} end."
				);
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "connection_browse");
				assert.equal(isEditorViewEditable(leafA.viewProxy), false);
				const connectDock = leafA.hostEl.querySelector(".more-arrows-connect-dock");
			assert.equal(!connectDock || connectDock.classList.contains("is-hidden"), true);

				// 5. CM6 Undo & Redo STILL work even while in Connection Browse (editable=false, readOnly=false)!
				assert.equal(leafA.undoOnce(), true);
				assert.equal(leafA.getDoc(), initial);
				assert.equal(leafA.redoOnce(), true);
				assert.equal(
					leafA.getDoc(),
					"Alpha {a1|#1e90ff|box}Source{/a1} and Target -> {a1|box}Dest{/a1} end."
				);

				// 6. Unrelated non-user plugin transaction is NOT blocked blindly
				leafA.edit({ from: 0, to: 0, insert: "[sync] " }, undefined);
				assert.equal(leafA.getDoc().startsWith("[sync] "), true);
			}
		);
	});

	test("CM-R03, S04 & S05: OriginMode transitions, recoverable failures, cancel, lifecycle/focus isolation, and cleanup release ownership safely", async () => {
		const doc = "First {a1|#1e90ff|box}Source{/a1} and {a1|box}Target{/a1} -> NextSpot end.";
		await withControllerHarness(
			{ docA: doc, docB: "Note B body." },
			async ({ controller, leafA, leafB, openLeaves, getDomHandlers, onModeChangedHooks }) => {
				let modeChangedEvents = 0;
				onModeChangedHooks.push(() => { modeChangedEvents += 1; });
				const handlers = getDomHandlers();

				// 1. Connect started in Normal Mode returns to Normal Mode on commit & cancel
				const sFrom = leafA.getDoc().indexOf("First");
				leafA.select(sFrom, sFrom + 5);
				controller.handleConnectCommand(leafA.editor);
				assert.equal(controller.getDebugSnapshot().originMode, "normal");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "anchor_select");
				// Recoverable validation failure (same-range/empty destination) stays in operation
				controller.handleConnectCommand(leafA.editor);
				assert.equal(controller.getDebugSnapshot().status, "source_selected");
				// Cancel returns to Normal without document mutation
				controller.cancel("user-cancel", false);
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");
				assert.equal(leafA.getDoc(), doc);

				// 2. Focus safety (S04): blur in Connection Mode does NOT turn off Connection Mode
				controller.setConnectionMode(leafA.markdownView, true);
				assert.equal(controller.getInteractionMode(leafA.markdownView), "connection");
				leafA.viewProxy.setFocused(false);
				handlers.blur({ relatedTarget: null }, leafA.viewProxy);
				assert.equal(controller.getInteractionMode(leafA.markdownView), "connection");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "connection_browse");
				leafA.viewProxy.setFocused(true);

				// 3. Opening a different note on the same leaf resets to Normal Mode and releases ownership
				leafA.setFilePath("DifferentNote.md");
				controller.handleWorkspaceChange("file-open");
				assert.equal(controller.getInteractionMode(leafA.markdownView), "normal");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");
				assert.equal(isEditorViewEditable(leafA.viewProxy), true);
				assert.ok(modeChangedEvents >= 1);

				// 4. Editor replacement releases the previous EditorView immediately
				controller.setConnectionMode(leafA.markdownView, true);
				assert.equal(isEditorViewEditable(leafA.viewProxy), false);
				const { oldView, newView } = leafA.replaceEditorView();
				controller.handleWorkspaceChange("layout-change");
				assert.equal(isEditorViewEditable(oldView), true);
				assert.equal(isEditorViewEditable(newView), false);

				// 5. Switching to unsupported raw Source Mode releases ownership & resets mode
				leafA.markdownView.setMode("source", false);
				controller.handleWorkspaceChange("layout-change");
				assert.equal(controller.getInteractionMode(leafA.markdownView), "normal");
				assert.equal(isEditorViewEditable(leafA.viewProxy), true);
				leafA.markdownView.setMode("source", true);

				// 6. Leaf destruction releases restrictions cleanly
				controller.setConnectionMode(leafB.markdownView, true);
				assert.equal(isEditorViewEditable(leafB.viewProxy), false);
				const leafBIdx = openLeaves.indexOf(leafB);
				openLeaves.splice(leafBIdx, 1);
				controller.handleWorkspaceChange("active-leaf-change");
				assert.equal(isEditorViewEditable(leafB.viewProxy), true);
				assert.equal(leafB.hostEl.classList.contains("more-arrows-connection-mode"), false);

				// 7. S05: Cancel via toggling mode off while in Reconnect returns cleanly with zero edits
				const beforeToggleCancel = leafA.getDoc();
				controller.setConnectionMode(leafA.markdownView, true);
				controller.selectConnectionInView(leafA.markdownView, "a1", 0);
				controller.handleMoveTargetSelected();
				assert.equal(controller.getDebugSnapshot().status, "reconnecting");
				controller.setConnectionMode(leafA.markdownView, false);
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(controller.getInteractionMode(leafA.markdownView), "normal");
				assert.equal(isEditorViewEditable(leafA.viewProxy), true);
				assert.equal(leafA.getDoc(), beforeToggleCancel);

				// 8. Plugin destroy() releases any active restricted views cleanly
				controller.setConnectionMode(leafA.markdownView, true);
				assert.equal(isEditorViewEditable(leafA.viewProxy), false);
				controller.destroy();
				assert.equal(isEditorViewEditable(leafA.viewProxy), true);
				assert.equal(leafA.hostEl.classList.contains("more-arrows-connection-mode"), false);
			}
		);
	});

	test("Stage C: Containing-block parity, bottom-strip probing with overlay exclusions, CSS fallback, timer cleanup, and prose-free layout diagnostics", async () => {
		const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
		assert.match(css, /\.markdown-source-view\.mod-cm6,\s*\.markdown-reading-view\s*\{\s*position:\s*relative;/);

		await withControllerHarness(
			{
				isMobile: true,
				docA: "ConfidentialProseAlpha {a1|#ff0000} connects ConfidentialProseBeta {a1} here."
			},
			async ({ controller, fakeWindow, fakeDocument, leafA }) => {
				leafA.hostEl._rect = { left: 0, top: 0, width: 390, height: 844 };
				fakeWindow.innerHeight = 844;
				fakeWindow.visualViewport.width = 390;
				fakeWindow.visualViewport.height = 844;
				fakeWindow.visualViewport.offsetTop = 0;

				// 1. With keyboard closed and zero measured chrome, dock uses safe CSS calc fallback rather than bare 8px
				fakeDocument.querySelectorAll = () => [];
				fakeDocument.elementsFromPoint = () => [];
				fakeWindow.getComputedStyle = (el) => ({
					display: el.style?.display ?? "block",
					visibility: "visible",
					opacity: "1",
					getPropertyValue: (prop) =>
						prop === "--safe-area-inset-bottom"
							? "34px"
							: prop === "--navbar-height"
								? "52px"
								: ""
				});

				assert.equal(controller.setConnectionMode(leafA.markdownView, true), "connection");
				const modeSnap = controller.getDiagnosticsSnapshot();
				assert.equal(modeSnap.interactionState.beforeEditable, true);
				assert.equal(modeSnap.interactionState.afterEditable, false);
				assert.equal(controller.selectConnectionInView(leafA.markdownView, "a1", 0), true);
				const dock = leafA.hostEl.querySelector(".more-arrows-connect-dock");
				assert.match(dock.style.bottom, /^calc\(10px \+/);

				// Check settled timers are scheduled and cleared on hide/cancel
				assert.ok(fakeWindow.pendingTimerCount() >= 2);
				controller.cancel("user-cancel", false);
				assert.equal(fakeWindow.pendingTimerCount(), 0);

				// 2. elementsFromPoint bottom-strip probing detects unclassed fixed navbar while excluding menus, modals, popovers, note content, and ancestors
				const outerWorkspace = new FakeElement();
				outerWorkspace.className = "workspace-leaf-content";
				outerWorkspace._isRoot = true;
				outerWorkspace._rect = { left: 0, top: 0, width: 390, height: 844 };
				outerWorkspace.appendChild(leafA.hostEl);

				const insideNoteDiv = new FakeElement();
				insideNoteDiv.className = "cm-content";
				insideNoteDiv._rect = { left: 16, top: 750, width: 350, height: 90 };
				leafA.hostEl.appendChild(insideNoteDiv);

				const popupMenu = new FakeElement();
				popupMenu.className = "menu";
				popupMenu._rect = { left: 40, top: 710, width: 200, height: 90 };

				const modalBackdrop = new FakeElement();
				modalBackdrop.className = "modal-container";
				modalBackdrop._rect = { left: 0, top: 700, width: 390, height: 144 };

				const tooltipOverlay = new FakeElement();
				tooltipOverlay.className = "tooltip";
				tooltipOverlay._rect = { left: 100, top: 720, width: 120, height: 40 };

				const unclassedFloatingNavbar = new FakeElement();
				unclassedFloatingNavbar.className = "floating-ios-bar";
				unclassedFloatingNavbar._rect = { left: 12, top: 762, width: 366, height: 62 };

				const probedCoords = [];
				fakeDocument.elementsFromPoint = (x, y) => {
					probedCoords.push({ x: Math.round(x), y: Math.round(y) });
					return [
						dock,
						popupMenu,
						modalBackdrop,
						tooltipOverlay,
						insideNoteDiv,
						outerWorkspace,
						unclassedFloatingNavbar
					];
				};

				assert.equal(controller.selectConnectionInView(leafA.markdownView, "a1", 0), true);
				assert.ok(probedCoords.length > 0);
				// Only unclassedFloatingNavbar (top=762) qualifies -> 844 - 762 + 10 = 92px
				assert.equal(dock.style.bottom, "92px");

				// OffsetParent containing block parity test (offsetParent differs from hostEl)
				const customContainer = new FakeElement();
				customContainer.className = "markdown-reading-view custom-offset-parent";
				customContainer._rect = { left: 0, top: 44, width: 390, height: 800 }; // bottom=844
				dock.offsetParent = customContainer;
				fakeWindow.dispatchEvent({ type: "orientationchange" });
				assert.equal(dock.style.bottom, "92px");

				// 3. Diagnostics include bounded interactionState & mobileLayout with ZERO note prose
				const snap = controller.getDiagnosticsSnapshot();
				assert.equal(snap.interactionState.interactionMode, "connection");
				assert.equal(snap.interactionState.effectiveOwnership, "connection_browse");
				assert.equal(snap.interactionState.effectiveEditable, false);
				assert.equal(snap.interactionState.afterEditable, false);
				assert.equal(snap.mobileLayout.containingBlockClass, "markdown-reading-view custom-offset-parent");
				assert.equal(snap.mobileLayout.fallbackSource, "measured_chrome");
				assert.equal(snap.mobileLayout.appliedDockBottom, "92px");
				assert.equal(snap.mobileLayout.cssInsets.safeAreaBottom, "34px");
				assert.equal(snap.mobileLayout.detectedObstructions.length, 1);
				assert.equal(snap.mobileLayout.detectedObstructions[0].source, "elementsFromPoint");
				assert.equal(snap.mobileLayout.detectedObstructions[0].className, "floating-ios-bar");

				const formatted = formatConnectDiagnostics(snap);
				assert.match(formatted, /\[Interaction State\]/);
				assert.match(formatted, /mode=connection, ownership=connection_browse, editable=false/);
				assert.match(formatted, /\[Mobile Layout\]/);
				assert.match(formatted, /fallback=measured_chrome appliedBottom=92px/);
				assert.equal(formatted.includes("ConfidentialProseAlpha"), false);
				assert.equal(formatted.includes("ConfidentialProseBeta"), false);

				// 4. destroy() clears all listeners & settled timers cleanly
				controller.destroy();
				assert.equal(fakeWindow.pendingTimerCount(), 0);
				assert.equal(fakeWindow.listenerCount(), 0);
				assert.equal(fakeWindow.visualViewport.listenerCount(), 0);
			}
		);
	});
});

describe("Phase 2 Ownership Transition Safety Remediation (S01-S05 Failure-Injection)", () => {
	test("1. Dispatch throws during mode entry fails closed without advertising Connection Mode or DOM classes", async () => {
		await withControllerHarness(
			{ docA: "Alpha {a1|#ff0000} connects Beta {a1}." },
			async ({ controller, leafA, onModeChangedHooks }) => {
				let hooks = 0;
				onModeChangedHooks.push(() => { hooks += 1; });

				leafA.setDispatchBehavior((_spec) => {
					throw new Error("Simulated CM6 dispatch error on entry");
				});

				const resultingMode = controller.setConnectionMode(leafA.markdownView, true);
				assert.equal(resultingMode, "normal");
				assert.equal(controller.getInteractionMode(leafA.markdownView), "normal");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");
				assert.equal(leafA.hostEl.classList.contains("more-arrows-connection-mode"), false);
				assert.equal(isEditorViewEditable(leafA.viewProxy), true);
				assert.equal(leafA.viewProxy.state.facet(moreArrowsMutationGuardActiveFacet), false);
				assert.equal(leafA.viewProxy.state.facet(moreArrowsOwnershipFacet), null);

				const dbg = controller.getDebugSnapshot();
				assert.equal(dbg.lastTransitionOk, false);
				assert.equal(dbg.lastFailureReason, "dispatch-threw");
				assert.equal(dbg.guardInstalled, false);
				assert.ok(hooks >= 1);

				// Normal editing still works in CM6
				leafA.setDispatchBehavior(null);
				leafA.edit({ from: 0, to: 0, insert: "OK " }, "input.type");
				assert.ok(leafA.getDoc().startsWith("OK "));
			}
		);
	});

	test("2 & 7. Dispatch throws during mode exit retains tracking, keeps transactionFilter and DOM handlers consistent, and recovers when unblocked", async () => {
		const doc = "Alpha {a1|#ff0000} connects Beta {a1}.";
		await withControllerHarness({ docA: doc }, async ({ controller, leafA, getDomHandlers }) => {
			assert.equal(controller.setConnectionMode(leafA.markdownView, true), "connection");
			assert.equal(leafA.viewProxy.state.facet(moreArrowsMutationGuardActiveFacet), true);

			// Inject failure during exit
			leafA.setDispatchBehavior(() => {
				throw new Error("Simulated CM6 dispatch error on exit");
			});
			const exitMode = controller.setConnectionMode(leafA.markdownView, false);
			assert.equal(exitMode, "connection");
			assert.equal(controller.getInteractionMode(leafA.markdownView), "connection");
			assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "connection_browse");
			assert.equal(isEditorViewEditable(leafA.viewProxy), false);
			assert.equal(leafA.viewProxy.state.facet(moreArrowsMutationGuardActiveFacet), true);
			assert.equal(leafA.hostEl.classList.contains("more-arrows-connection-mode"), true);

			const rec = controller.getOwnershipRecoveryState();
			assert.equal(rec.restrictedCount, 1);
			assert.equal(rec.pendingReleaseCount, 1);
			assert.equal(rec.pendingViews[0].lastFailureReason, "dispatch-threw");
			assert.equal(controller.getDebugSnapshot().releasePending, true);

			// Both transactionFilter AND DOM guard handlers continue agreeing with CM6 state
			leafA.setDispatchBehavior((spec, runDefault) => {
				if (spec?.effects) throw new Error("Still blocking compartment exit");
				return runDefault(spec);
			});
			leafA.edit({ from: 0, to: 1, insert: "Z" }, "input.type");
			assert.equal(leafA.getDoc(), doc);
			const guardExts = createMoreArrowsMutationGuardExtension((v) =>
				Boolean(v.state?.facet?.(moreArrowsMutationGuardActiveFacet))
			);
			const domGuard = guardExts.find((e) => e?.__maExt === "domEventHandlers");
			let prevented = false;
			assert.equal(domGuard.handlers.paste({ preventDefault() { prevented = true; } }, leafA.viewProxy), true);
			assert.equal(prevented, true);

			// Also verify destroy() while live dispatch throws does NOT erase restrictedViews tracking
			leafA.setDispatchBehavior(() => {
				throw new Error("Still failing on unload");
			});
			controller.destroy();
			assert.equal(controller.getOwnershipRecoveryState().restrictedCount, 1);
			assert.equal(controller.getOwnershipRecoveryState().pendingReleaseCount, 1);
			void getDomHandlers;
		});
	});

	test("3. Silent no-op dispatch (returns without applying reconfiguration) fails closed on entry and exit", async () => {
		const doc = "Alpha {a1|#ff0000} connects Beta {a1}.";
		await withControllerHarness({ docA: doc }, async ({ controller, leafA }) => {
			// No-op on entry
			leafA.setDispatchBehavior(() => {
				// Intentionally do nothing and do not throw
			});
			const enterRes = controller.setConnectionMode(leafA.markdownView, true);
			assert.equal(enterRes, "normal");
			assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");
			assert.equal(leafA.hostEl.classList.contains("more-arrows-connection-mode"), false);
			assert.equal(leafA.viewProxy.state.facet(moreArrowsMutationGuardActiveFacet), false);
			assert.equal(controller.getDebugSnapshot().lastFailureReason, "reconfigure-not-applied");

			// Allow entry, then no-op on exit
			leafA.setDispatchBehavior(null);
			assert.equal(controller.setConnectionMode(leafA.markdownView, true), "connection");
			leafA.setDispatchBehavior(() => {
				// Silent no-op on exit
			});
			const exitRes = controller.setConnectionMode(leafA.markdownView, false);
			assert.equal(exitRes, "connection");
			assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "connection_browse");
			assert.equal(isEditorViewEditable(leafA.viewProxy), false);
			assert.equal(controller.getDebugSnapshot().releasePending, true);
			assert.equal(controller.getDebugSnapshot().lastFailureReason, "reconfigure-not-applied");
			assert.equal(controller.getOwnershipRecoveryState().pendingReleaseCount, 1);
		});
	});

	test("4. Missing Compartment fails closed on Connection Mode, Connect, and Reconnect without unguarded operations", async () => {
		const doc = "Alpha {a1|#ff0000} connects Beta {a1} and Gamma.";
		await withControllerHarness({ docA: doc }, async ({ controller, leafA }) => {
			leafA.rebuildWithoutCompartment();

			// Connection Mode entry fails closed
			const enterMode = controller.setConnectionMode(leafA.markdownView, true);
			assert.equal(enterMode, "normal");
			assert.equal(controller.getDebugSnapshot().compartmentPresent, false);
			assert.equal(controller.getDebugSnapshot().lastFailureReason, "missing-compartment");
			assert.equal(leafA.hostEl.classList.contains("more-arrows-connection-mode"), false);

			// Connect command fails closed and never activates source_selected without guard
			leafA.select(0, 5);
			controller.handleConnectCommand(leafA.editor);
			assert.equal(controller.getDebugSnapshot().status, "idle");
			assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");
			const connectDock = leafA.hostEl.querySelector(".more-arrows-connect-dock");
			assert.equal(!connectDock || connectDock.classList.contains("is-hidden"), true);

			// startAttachMissing / Reconnect entry also fails closed without compartment
			const started = controller.startAttachMissing(leafA.markdownView, {
				arrowId: "a1",
				role: "target"
			});
			assert.equal(started, false);
			assert.equal(controller.getDebugSnapshot().status, "idle");
			assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");
		});
	});

	test("5. Failed cleanup followed by bounded recovery via lifecycle focus/workspace events, plus disconnected editor isolation", async () => {
		const doc = "Alpha {a1|#ff0000} connects Beta {a1}.";
		await withControllerHarness({ docA: doc }, async ({ controller, leafA, getDomHandlers }) => {
			const handlers = getDomHandlers();
			assert.equal(controller.setConnectionMode(leafA.markdownView, true), "connection");

			// Fail exit up to retry limit, then succeed on explicit/focus after dispatch heals
			leafA.setDispatchBehavior(() => {
				throw new Error("Blocked compartment exit");
			});
			assert.equal(controller.setConnectionMode(leafA.markdownView, false), "connection");
			assert.equal(controller.getOwnershipRecoveryState().pendingReleaseCount, 1);

			// Bound check: repeated workspace failures stop retrying after MAX_OWNERSHIP_RELEASE_RETRIES (3)
			controller.handleWorkspaceChange("layout-change");
			controller.handleWorkspaceChange("layout-change");
			controller.handleWorkspaceChange("layout-change");
			assert.equal(controller.getOwnershipRecoveryState().pendingViews[0].attempts, 3);

			// Heal dispatch -> focus triggers recovery (note attempts=3 stops focus auto-retry? wait: focus resets when <3! Test <3 focus recovery AND explicit exit)
			assert.equal(controller.setConnectionMode(leafA.markdownView, false), "connection"); // still failing
			assert.equal(controller.getOwnershipRecoveryState().pendingViews[0].attempts, 4);

			// Fresh leaf with 1 failed exit -> heals -> focus recovers automatically and allows typing!
			leafA.setDispatchBehavior(null);
			assert.equal(controller.setConnectionMode(leafA.markdownView, false), "normal");
			assert.equal(controller.setConnectionMode(leafA.markdownView, true), "connection");
			leafA.setDispatchBehavior(() => {
				throw new Error("Transient exit error");
			});
			assert.equal(controller.setConnectionMode(leafA.markdownView, false), "connection");
			assert.equal(controller.getOwnershipRecoveryState().pendingViews[0].attempts, 1);

			leafA.setDispatchBehavior(null);
			handlers.focus({}, leafA.viewProxy);
			assert.equal(controller.getInteractionMode(leafA.markdownView), "normal");
			assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");
			assert.equal(controller.getOwnershipRecoveryState().pendingReleaseCount, 0);
			assert.equal(controller.getOwnershipRecoveryState().restrictedCount, 0);
			assert.equal(isEditorViewEditable(leafA.viewProxy), true);
			leafA.edit({ from: 0, to: 0, insert: "Recovered " }, "input.type");
			assert.ok(leafA.getDoc().startsWith("Recovered "));

			// Disconnected view failing cleanup goes to disconnectedUnverifiedCount, NOT live pendingReleaseCount
			assert.equal(controller.setConnectionMode(leafA.markdownView, true), "connection");
			leafA.setDisconnected(true);
			leafA.setDispatchBehavior(() => {
				throw new Error("Disconnected dispatch failure");
			});
			assert.equal(controller.setConnectionMode(leafA.markdownView, false), "connection");
			const recAfterDisconnect = controller.getOwnershipRecoveryState();
			assert.equal(recAfterDisconnect.pendingReleaseCount, 0);
			assert.equal(recAfterDisconnect.disconnectedUnverifiedCount, 1);
			// Subsequent workspace changes do not loop retries on the disconnected view
			controller.handleWorkspaceChange("layout-change");
			assert.equal(controller.getOwnershipRecoveryState().disconnectedUnverifiedCount, 1);
			leafA.setDisconnected(false);
		});
	});

	test("6. Host editable=false is preserved across Normal <-> Connection Mode <-> Anchor Select and detects silent failures", async () => {
		await withControllerHarness(
			{
				docA: "HostLocked alpha connects HostLocked target.",
				hostEditableExtA: (await import("@codemirror/state")).Prec.low(
					globalThis.__maStubEditorView.editable.of(false)
				)
			},
			async ({ controller, leafA }) => {
				assert.equal(isEditorViewEditable(leafA.viewProxy), false);
				assert.equal(leafA.viewProxy.state.facet(moreArrowsMutationGuardActiveFacet), false);

				// Silent no-op entry while host editable=false MUST STILL FAIL because Compartment & guard were NOT installed!
				leafA.setDispatchBehavior(() => {});
				assert.equal(controller.setConnectionMode(leafA.markdownView, true), "normal");
				assert.equal(controller.getDebugSnapshot().lastFailureReason, "reconfigure-not-applied");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");

				// Real entry installs compartment & guard
				leafA.setDispatchBehavior(null);
				assert.equal(controller.setConnectionMode(leafA.markdownView, true), "connection");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "connection_browse");
				assert.equal(leafA.viewProxy.state.facet(moreArrowsMutationGuardActiveFacet), true);
				assert.equal(isEditorViewEditable(leafA.viewProxy), false);

				// Anchor select keeps host editable=false AND activates guard
				leafA.select(0, 10);
				controller.handleConnectCommand(leafA.editor);
				assert.equal(controller.getDebugSnapshot().status, "source_selected");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "anchor_select");
				assert.equal(isEditorViewEditable(leafA.viewProxy), false);
				assert.equal(leafA.viewProxy.state.facet(moreArrowsMutationGuardActiveFacet), true);

				// Cancel & exit Connection Mode preserves host editable=false while removing guard
				controller.cancel("user-cancel", false);
				assert.equal(controller.setConnectionMode(leafA.markdownView, false), "normal");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");
				assert.equal(leafA.viewProxy.state.facet(moreArrowsMutationGuardActiveFacet), false);
				assert.equal(isEditorViewEditable(leafA.viewProxy), false);
			}
		);
	});

	test("8. Active-operation Undo/Redo, external editor transactions, and external vault modification maintain or cancel snapshots safely", async () => {
		const initial = "Pre. SourceWord connects TargetWord. `code` here.";
		await withControllerHarness({ docA: initial }, async ({ controller, leafA, setVaultFile }) => {
			// External edit before anchor selection: insert "Intro " -> SourceWord moves +6
			const s0 = leafA.getDoc().indexOf("SourceWord");
			leafA.select(s0, s0 + 10);
			controller.handleConnectCommand(leafA.editor);
			assert.equal(controller.getDebugSnapshot().status, "source_selected");

			// 1. Third-party external transaction before source remaps sourceRange & updates dock cleanly
			leafA.edit({ from: 0, to: 0, insert: "Intro " });
			assert.equal(controller.getDebugSnapshot().status, "source_selected");
			assert.deepEqual(controller.getDebugSnapshot().sourceRange, { from: s0 + 6, to: s0 + 16 });

			// Undo that external transaction while active -> remaps back cleanly!
			assert.equal(leafA.undoOnce(), true);
			assert.equal(controller.getDebugSnapshot().status, "source_selected");
			assert.deepEqual(controller.getDebugSnapshot().sourceRange, { from: s0, to: s0 + 10 });

			// Redo it while active -> remaps forward cleanly!
			assert.equal(leafA.redoOnce(), true);
			assert.equal(controller.getDebugSnapshot().status, "source_selected");
			assert.deepEqual(controller.getDebugSnapshot().sourceRange, { from: s0 + 6, to: s0 + 16 });

			// 2. Auto-save vault modify matching live text must NOT falsely cancel active session
			controller.handleExternalFileModify("NoteA.md", leafA.getDoc());
			assert.equal(controller.getDebugSnapshot().status, "source_selected");

			// 3. Diverged external vault modify cancels without modifying editor text and releases ownership
			const editorDocBefore = leafA.getDoc();
			controller.handleExternalFileModify("NoteA.md", "Completely different disk content");
			assert.equal(controller.getDebugSnapshot().status, "idle");
			assert.equal(leafA.getDoc(), editorDocBefore);
			assert.equal(leafA.viewProxy.state.facet(moreArrowsMutationGuardActiveFacet), false);

			// 4. Async vault cachedRead divergence check cancels safely
			const s1 = leafA.getDoc().indexOf("SourceWord");
			leafA.select(s1, s1 + 10);
			controller.handleConnectCommand(leafA.editor);
			assert.equal(controller.getDebugSnapshot().status, "source_selected");
			setVaultFile("NoteA.md", "Async diverged disk text");
			controller.handleExternalFileModify("NoteA.md");
			await new Promise((r) => setTimeout(r, 0));
			assert.equal(controller.getDebugSnapshot().status, "idle");
			assert.equal(leafA.viewProxy.state.facet(moreArrowsMutationGuardActiveFacet), false);

			// 5. Reconnecting operation: external transaction touching relocated token cancels safely & releases ownership
			const doc2 = "Alpha {a1|#ff0000} connects Beta {a1} to Gamma.";
			leafA.edit({ from: 0, to: leafA.getDoc().length, insert: doc2 });
			controller.setConnectionMode(leafA.markdownView, true);
			assert.equal(controller.selectConnectionInView(leafA.markdownView, "a1", 0), true);
			controller.handleMoveTargetSelected();
			assert.equal(controller.getDebugSnapshot().status, "reconnecting");
			const tokIdx = leafA.getDoc().indexOf("{a1}");
			leafA.edit({ from: tokIdx, to: tokIdx + 4, insert: "" });
			assert.equal(controller.getDebugSnapshot().status, "idle");
			assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "connection_browse");
		});
	});

	test("9. Successful Connect & Reconnect commits followed by ownership release failure keep committed text and recover cleanly", async () => {
		await withControllerHarness(
			{ docA: "Alpha connects Beta and Gamma." },
			async ({ controller, leafA, getDomHandlers, insertedArrows }) => {
				const handlers = getDomHandlers();

				// A. Connect commit succeeds, subsequent release to normal fails -> doc stays committed, recovery completes later
				const aFrom = leafA.getDoc().indexOf("Alpha");
				const bFrom = leafA.getDoc().indexOf("Beta");
				leafA.select(aFrom, aFrom + 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(bFrom, bFrom + 4);
				const docBeforeCommit = leafA.getDoc();

				leafA.setDispatchBehavior((spec, runDefault) => {
					// Fail ONLY ownershipCompartment reconfigure effects (let document commit transaction succeed!)
					const effs = Array.isArray(spec?.effects) ? spec.effects : spec?.effects ? [spec.effects] : [];
					if (effs.some((e) => e?.value && typeof e.value === "object" && "compartment" in e.value)) {
						throw new Error("Post-commit release failed");
					}
					return runDefault(spec);
				});

				controller.handleConnectCommand(leafA.editor);
				const committedConnectDoc = leafA.getDoc();
				assert.notEqual(committedConnectDoc, docBeforeCommit);
				assert.ok(committedConnectDoc.includes("{a1|"));
				assert.equal(insertedArrows.length, 1);
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(controller.getOwnershipRecoveryState().pendingReleaseCount, 1);

				// Heal dispatch -> focus finishes recovery without touching committed doc!
				leafA.setDispatchBehavior(null);
				handlers.focus({}, leafA.viewProxy);
				assert.equal(controller.getOwnershipRecoveryState().pendingReleaseCount, 0);
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");
				assert.equal(leafA.getDoc(), committedConnectDoc);

				// B. Reconnect commit from Connection Mode (originMode=connection) followed by compartment failure on post-commit transition keeps committed text & recovers cleanly
				const gFrom = leafA.getDoc().indexOf("Gamma");
				assert.equal(controller.setConnectionMode(leafA.markdownView, true), "connection");
				assert.equal(controller.selectConnectionInView(leafA.markdownView, "a1", 0), true);
				controller.handleMoveTargetSelected();
				leafA.select(gFrom, gFrom + 5);
				leafA.setDispatchBehavior((spec, runDefault) => {
					const effs = Array.isArray(spec?.effects) ? spec.effects : spec?.effects ? [spec.effects] : [];
					if (effs.some((e) => e?.value && typeof e.value === "object" && "compartment" in e.value)) {
						throw new Error("Post-reconnect transition to connection_browse failed");
					}
					return runDefault(spec);
				});
				const confirmBtn = leafA.hostEl.querySelector(".more-arrows-connect-confirm");
				confirmBtn.dispatchEvent({ type: "click" });
				assert.ok(leafA.getDoc().includes("{a1|box}Gamma{/a1}"));
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(controller.getDebugSnapshot().releasePending, true);
				assert.equal(controller.getOwnershipRecoveryState().pendingReleaseCount, 1);
				assert.equal(
					controller.getOwnershipRecoveryState().pendingViews[0]?.targetOwnership,
					"connection_browse"
				);
				assert.equal(
					controller.getHeaderModeToggleState(leafA.markdownView).requestedMode,
					"connection"
				);
				assert.equal(
					controller.getHeaderModeToggleState(leafA.markdownView).isReleasePending,
					true
				);
				assert.equal(controller.getHeaderModeToggleState(leafA.markdownView).ariaPressed, "mixed");

				leafA.setDispatchBehavior(null);
				handlers.focus({}, leafA.viewProxy);
				assert.equal(controller.getDebugSnapshot().releasePending, false);
				assert.equal(controller.getOwnershipRecoveryState().pendingReleaseCount, 0);
				assert.equal(controller.getInteractionMode(leafA.markdownView), "connection");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "connection_browse");
				assert.equal(isEditorViewEditable(leafA.viewProxy), false);
				assert.equal(
					controller.getHeaderModeToggleState(leafA.markdownView).isReleasePending,
					false
				);
				assert.equal(controller.getHeaderModeToggleState(leafA.markdownView).ariaPressed, "true");
				assert.ok(leafA.getDoc().includes("{a1|box}Gamma{/a1}"));
			}
		);
	});

	test("10. Two leaves displaying the same note remain strictly isolated across modes and failed transitions", async () => {
		const sharedDoc = "SharedOne {a1|#ff0000} connects SharedTwo {a1}.";
		await withControllerHarness(
			{ sameDocForB: true, docA: sharedDoc, docB: sharedDoc },
			async ({ controller, leafA, leafB, setActiveLeaf }) => {
				// Leaf A enters Connection Mode; Leaf B (same note!) stays Normal & editable
				assert.equal(controller.setConnectionMode(leafA.markdownView, true), "connection");
				assert.equal(controller.getInteractionMode(leafA.markdownView), "connection");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "connection_browse");
				assert.equal(isEditorViewEditable(leafA.viewProxy), false);
				assert.equal(leafA.viewProxy.state.facet(moreArrowsMutationGuardActiveFacet), true);

				assert.equal(controller.getInteractionMode(leafB.markdownView), "normal");
				assert.equal(controller.getEffectiveOwnership(leafB.markdownView), "normal");
				assert.equal(isEditorViewEditable(leafB.viewProxy), true);
				assert.equal(leafB.viewProxy.state.facet(moreArrowsMutationGuardActiveFacet), false);
				assert.equal(leafB.hostEl.classList.contains("more-arrows-connection-mode"), false);

				// Switching active leaf to Leaf B keeps Leaf A isolated & Leaf B editable
				setActiveLeaf(leafB);
				controller.handleWorkspaceChange("active-leaf-change");
				leafB.edit({ from: 0, to: 0, insert: "LeafBEdit " }, "input.type");
				assert.ok(leafB.getDoc().startsWith("LeafBEdit "));
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "connection_browse");
				assert.equal(controller.getEffectiveOwnership(leafB.markdownView), "normal");

				// Failed exit on Leaf A does NOT affect Leaf B
				leafA.setDispatchBehavior(() => {
					throw new Error("LeafA exit failure");
				});
				assert.equal(controller.setConnectionMode(leafA.markdownView, false), "connection");
				assert.equal(controller.getEffectiveOwnership(leafB.markdownView), "normal");
				assert.equal(isEditorViewEditable(leafB.viewProxy), true);
			}
		);
	});

	test("11. Missing view.state on restricted or replaced view keeps pendingRelease & disconnectedUnverified tracking", async () => {
		await withControllerHarness(
			{ docA: "Alpha connects Beta end." },
			async ({ controller, leafA, getDomHandlers }) => {
				const handlers = getDomHandlers();

				// A. Connected missing-state when exiting Connection Mode stays tracked and recovers once state returns
				assert.equal(controller.setConnectionMode(leafA.markdownView, true), "connection");
				leafA.viewProxy.setStateMissing(true);
				controller.setConnectionMode(leafA.markdownView, false);
				assert.equal(controller.getOwnershipRecoveryState().restrictedCount, 1);
				assert.equal(controller.getOwnershipRecoveryState().pendingReleaseCount, 1);
				assert.equal(
					controller.getOwnershipRecoveryState().pendingViews[0]?.lastFailureReason,
					"missing-state"
				);
				assert.equal(controller.getHeaderModeToggleState(leafA.markdownView).isReleasePending, true);

				leafA.viewProxy.setStateMissing(false);
				handlers.focus({}, leafA.viewProxy);
				assert.equal(controller.getOwnershipRecoveryState().restrictedCount, 0);
				assert.equal(controller.getOwnershipRecoveryState().pendingReleaseCount, 0);
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");

				// B. Replaced view that is disconnected AND missing-state increments disconnectedUnverifiedCount
				assert.equal(controller.setConnectionMode(leafA.markdownView, true), "connection");
				const { oldView } = leafA.replaceEditorView();
				oldView.dom = { isConnected: false };
				oldView.setStateMissing(true);
				controller.handleWorkspaceChange("layout-change");
				const recovery = controller.getOwnershipRecoveryState();
				assert.equal(recovery.disconnectedUnverifiedCount, 1);
				// Both the disconnected unverified oldView and active newView (connection_browse) are restricted
				assert.equal(recovery.restrictedCount, 2);
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "connection_browse");
				// Exit Connection Mode on leafA -> active newView releases cleanly, leaving only unverified oldView
				assert.equal(controller.setConnectionMode(leafA.markdownView, false), "normal");
				assert.equal(controller.getOwnershipRecoveryState().restrictedCount, 1);
			}
		);
	});

	test("12. Header toggle stays truthful after failed anchor_select release and recovers via toggle click", async () => {
		await withControllerHarness(
			{ docA: "Alpha connects Beta end." },
			async ({ controller, leafA }) => {
				const aFrom = leafA.getDoc().indexOf("Alpha");
				const bFrom = leafA.getDoc().indexOf("Beta");
				leafA.select(aFrom, aFrom + 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(bFrom, bFrom + 4);

				// Fail compartment reconfigure on release after Connect commit from Normal Mode
				leafA.setDispatchBehavior((spec, runDefault) => {
					const effs = Array.isArray(spec?.effects) ? spec.effects : spec?.effects ? [spec.effects] : [];
					if (effs.some((e) => e?.value && typeof e.value === "object" && "compartment" in e.value)) {
						throw new Error("Release to normal failed");
					}
					return runDefault(spec);
				});
				controller.handleConnectCommand(leafA.editor);

				const hdrState = controller.getHeaderModeToggleState(leafA.markdownView);
				assert.equal(hdrState.mode, "normal");
				assert.equal(hdrState.requestedMode, "normal");
				assert.equal(hdrState.effectiveOwnership, "anchor_select");
				assert.equal(hdrState.isActive, true);
				assert.equal(hdrState.isReleasePending, true);
				assert.equal(hdrState.ariaPressed, "mixed");
				assert.match(hdrState.label, /recovery pending/i);

				// Verify ArrowsPlugin.refreshHeaderModeToggles reflects truthful warning/active state on button DOM
				const plugin = Object.create(ArrowsPlugin.prototype);
				plugin.connectionController = controller;
				const addedButtons = [];
				leafA.markdownView.addAction = (_icon, label, cb) => {
					const classes = new Set();
					const attrs = {};
					const btn = {
						isConnected: true,
						attrs,
						classes,
						cb,
						classList: {
							add(c) {
								classes.add(c);
							},
							toggle(c, force) {
								if (force) classes.add(c);
								else classes.delete(c);
							}
						},
						setAttribute(k, v) {
							attrs[k] = v;
						},
						remove() {
							this.isConnected = false;
						}
					};
					addedButtons.push(btn);
					return btn;
				};
				plugin.modeToggleButtons = new Map();
				plugin.headerActionButtons = new Map();
				plugin.app = {
					workspace: {
						iterateAllLeaves(cb) {
							cb({ view: leafA.markdownView });
						}
					}
				};
				plugin.refreshHeaderModeToggles();
				assert.equal(addedButtons.length, 1);
				assert.equal(addedButtons[0].classes.has("more-arrows-mode-toggle"), true);
				assert.equal(addedButtons[0].classes.has("is-active"), true);
				assert.equal(addedButtons[0].classes.has("more-arrows-mode-release-pending"), true);
				assert.equal(addedButtons[0].attrs["aria-pressed"], "mixed");
				assert.match(addedButtons[0].attrs["aria-label"], /recovery pending/i);

				// Heal dispatch and click header toggle: MUST recover to Normal Mode, NOT enter Connection Mode
				leafA.setDispatchBehavior(null);
				addedButtons[0].cb();
				plugin.refreshHeaderModeToggles();
				assert.equal(controller.getInteractionMode(leafA.markdownView), "normal");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");
				assert.equal(controller.getOwnershipRecoveryState().pendingReleaseCount, 0);
				assert.equal(addedButtons[0].classes.has("is-active"), false);
				assert.equal(addedButtons[0].classes.has("more-arrows-mode-release-pending"), false);
				assert.equal(addedButtons[0].attrs["aria-pressed"], "false");
				const afterHdr = controller.getHeaderModeToggleState(leafA.markdownView);
				assert.equal(afterHdr.isActive, false);
				assert.equal(afterHdr.isReleasePending, false);
				assert.equal(afterHdr.ariaPressed, "false");
			}
		);
	});

	test("13. Confirmation awaits in-flight vault.cachedRead before committing (S05 async race guard)", async () => {
		await withControllerHarness(
			{ docA: "Alpha connects Beta and Gamma." },
			async ({ controller, leafA, setVaultFile, setVaultReadHandler, insertedArrows }) => {
				const initialDoc = leafA.getDoc();
				setVaultFile("NoteA.md", initialDoc);

				let resolveRead = null;
				setVaultReadHandler(
					() =>
						new Promise((resolve) => {
							resolveRead = resolve;
						})
				);

				// A. Diverged disk text cancels session once read resolves, preventing stale commit
				const aFrom = leafA.getDoc().indexOf("Alpha");
				const bFrom = leafA.getDoc().indexOf("Beta");
				leafA.select(aFrom, aFrom + 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(bFrom, bFrom + 4);

				controller.handleExternalFileModify("NoteA.md");
				controller.handleConnectCommand(leafA.editor);
				// Synchronously deferred while cachedRead is still in flight
				assert.equal(leafA.getDoc(), initialDoc);
				assert.equal(insertedArrows.length, 0);

				resolveRead("Alpha EXTERNALLY MODIFIED Beta and Gamma.");
				await new Promise((r) => setTimeout(r, 0));
				assert.equal(leafA.getDoc(), initialDoc);
				assert.equal(insertedArrows.length, 0);
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");

				// B. Matching disk text commits once (ignoring duplicate confirm taps while awaiting read)
				let resolveRead2 = null;
				setVaultReadHandler(
					() =>
						new Promise((resolve) => {
							resolveRead2 = resolve;
						})
				);
				leafA.select(aFrom, aFrom + 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(bFrom, bFrom + 4);

				controller.handleExternalFileModify("NoteA.md");
				controller.handleConnectCommand(leafA.editor);
				controller.handleConnectCommand(leafA.editor);
				assert.equal(leafA.getDoc(), initialDoc);

				resolveRead2(initialDoc);
				await new Promise((r) => setTimeout(r, 0));
				assert.notEqual(leafA.getDoc(), initialDoc);
				assert.equal(insertedArrows.length, 1);
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");
			}
		);
	});

	test("14. applyAtomicTextChanges fails closed when CM6 dispatch silently drops transaction", async () => {
		await withControllerHarness(
			{ docA: "Alpha connects Beta and Gamma." },
			async ({ controller, leafA, insertedArrows }) => {
				const initialDoc = leafA.getDoc();
				const aFrom = initialDoc.indexOf("Alpha");
				const bFrom = initialDoc.indexOf("Beta");

				// A. Connect commit with silently no-oping CM6 dispatch fails closed without completing session
				leafA.select(aFrom, aFrom + 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(bFrom, bFrom + 4);
				leafA.setDispatchBehavior(() => {
					// Silent drop (neither throws nor applies change)
				});
				controller.handleConnectCommand(leafA.editor);
				assert.equal(leafA.getDoc(), initialDoc);
				assert.equal(insertedArrows.length, 0);
				assert.equal(controller.getDebugSnapshot().status, "source_selected");

				// Heal dispatch -> second confirm succeeds cleanly
				leafA.setDispatchBehavior(null);
				controller.handleConnectCommand(leafA.editor);
				assert.ok(leafA.getDoc().includes("{a1|"));
				assert.equal(insertedArrows.length, 1);
				assert.equal(controller.getDebugSnapshot().status, "idle");

				// B. Reconnect commit with silently no-oping CM6 dispatch fails closed without leaving reconnecting
				const docWithArrow = leafA.getDoc();
				const gFrom = docWithArrow.indexOf("Gamma");
				assert.equal(controller.setConnectionMode(leafA.markdownView, true), "connection");
				assert.equal(controller.selectConnectionInView(leafA.markdownView, "a1", 0), true);
				controller.handleMoveTargetSelected();
				leafA.select(gFrom, gFrom + 5);
				leafA.setDispatchBehavior(() => {
					// Silent drop
				});
				const confirmBtn = leafA.hostEl.querySelector(".more-arrows-connect-confirm");
				confirmBtn.dispatchEvent({ type: "click" });
				assert.equal(leafA.getDoc(), docWithArrow);
				assert.equal(controller.getDebugSnapshot().status, "reconnecting");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "anchor_select");

				// Heal dispatch -> confirm succeeds and returns to connection_browse
				leafA.setDispatchBehavior(null);
				confirmBtn.dispatchEvent({ type: "click" });
				assert.ok(leafA.getDoc().includes("{a1|box}Gamma{/a1}"));
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "connection_browse");
			}
		);
	});
});

describe("Phase 2 Targeted S05 Remediation (S05-F01 External Validation Barrier & S05-F02 Mutation Outcome)", () => {
	const flushMicrotasks = () => new Promise((r) => setTimeout(r, 0));

	test("S05-F01: overlapping vault reads (older last, newer last, conflict->match, arriving while waiting, rejection, duplicate confirm)", async () => {
		const initial = "Alpha connects Beta and Gamma.";

		// 1. Two overlapping reads A & B; B resolves matching FIRST, A resolves diverged LAST -> zero commit!
		await withControllerHarness(
			{ docA: initial },
			async ({ controller, leafA, setVaultFile, setVaultReadHandler, insertedArrows }) => {
				setVaultFile("NoteA.md", initial);
				const resolvers = [];
				setVaultReadHandler(() => new Promise((resolve) => resolvers.push(resolve)));

				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(15, 19);

				controller.handleExternalFileModify("NoteA.md"); // Read A
				controller.handleExternalFileModify("NoteA.md"); // Read B
				controller.handleConnectCommand(leafA.editor); // Request confirm
				controller.handleConnectCommand(leafA.editor); // Duplicate confirm while waiting

				// Resolve B (newer) with matching text -> MUST NOT commit while A is still pending!
				resolvers[1](initial);
				await flushMicrotasks();
				assert.equal(leafA.getDoc(), initial);
				assert.equal(insertedArrows.length, 0);
				assert.equal(controller.getDebugSnapshot().status, "source_selected");

				// Resolve A (older) with diverged disk text -> cancels safely, zero commit, ownership restored
				resolvers[0]("Alpha EXTERNALLY MODIFIED Beta and Gamma.");
				await flushMicrotasks();
				assert.equal(leafA.getDoc(), initial);
				assert.equal(insertedArrows.length, 0);
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");
				assert.equal(leafA.viewProxy.state.facet(moreArrowsMutationGuardActiveFacet), false);
			}
		);

		// 2. Two overlapping reads A & B; A resolves conflicting FIRST, B resolves matching LAST -> conflict preserved, zero commit!
		await withControllerHarness(
			{ docA: initial },
			async ({ controller, leafA, setVaultFile, setVaultReadHandler, insertedArrows }) => {
				setVaultFile("NoteA.md", initial);
				const resolvers = [];
				setVaultReadHandler(() => new Promise((resolve) => resolvers.push(resolve)));

				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(15, 19);

				controller.handleExternalFileModify("NoteA.md"); // Read A
				controller.handleExternalFileModify("NoteA.md"); // Read B
				controller.handleConnectCommand(leafA.editor);

				resolvers[0]("Alpha CONFLICTED Beta and Gamma.");
				await flushMicrotasks();
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(leafA.getDoc(), initial);

				// Subsequent matching read B must NOT resurrect or commit
				resolvers[1](initial);
				await flushMicrotasks();
				assert.equal(leafA.getDoc(), initial);
				assert.equal(insertedArrows.length, 0);
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");
			}
		);

		// 3. Additional read C arrives while confirmation is waiting + newer read resolves last -> waits for ALL, commits ONCE
		await withControllerHarness(
			{ docA: initial },
			async ({ controller, leafA, setVaultFile, setVaultReadHandler, insertedArrows }) => {
				setVaultFile("NoteA.md", initial);
				const resolvers = [];
				setVaultReadHandler(() => new Promise((resolve) => resolvers.push(resolve)));

				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(15, 19);

				controller.handleExternalFileModify("NoteA.md"); // Read A
				controller.handleConnectCommand(leafA.editor); // Confirm waits on A
				controller.handleConnectCommand(leafA.editor); // Duplicate confirm ignored

				// Read C arrives while confirmation is already waiting
				controller.handleExternalFileModify("NoteA.md"); // Read C
				assert.equal(resolvers.length, 2);

				// Resolve A matching -> MUST still wait for C!
				resolvers[0](initial);
				await flushMicrotasks();
				assert.equal(leafA.getDoc(), initial);
				assert.equal(insertedArrows.length, 0);
				assert.equal(controller.getDebugSnapshot().status, "source_selected");

				// Resolve C matching -> commits exactly ONCE and restores Normal ownership
				resolvers[1](initial);
				await flushMicrotasks();
				assert.ok(leafA.getDoc().includes("{a1|"));
				assert.equal(insertedArrows.length, 1);
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");
				assert.equal(leafA.viewProxy.state.facet(moreArrowsMutationGuardActiveFacet), false);
			}
		);

		// 4. Vault read rejects -> safely cancels and blocks commit
		await withControllerHarness(
			{ docA: initial },
			async ({ controller, leafA, setVaultFile, setVaultReadHandler, insertedArrows }) => {
				setVaultFile("NoteA.md", initial);
				const rejectors = [];
				setVaultReadHandler(() => new Promise((_resolve, reject) => rejectors.push(reject)));

				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(15, 19);

				controller.handleExternalFileModify("NoteA.md");
				controller.handleConnectCommand(leafA.editor);
				assert.equal(leafA.getDoc(), initial);

				rejectors[0](new Error("iCloud transient read failure"));
				await flushMicrotasks();
				assert.equal(leafA.getDoc(), initial);
				assert.equal(insertedArrows.length, 0);
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");
				assert.equal(leafA.viewProxy.state.facet(moreArrowsMutationGuardActiveFacet), false);
			}
		);
	});

	test("S05-F01: cancel, note switch, editor replacement, and late stale-session completions while validation is pending", async () => {
		const initial = "Alpha connects Beta and Gamma.";

		// A. Cancel while validation is pending + late completion from invalidated session ignored by new session
		await withControllerHarness(
			{ docA: initial },
			async ({ controller, leafA, setVaultFile, setVaultReadHandler, insertedArrows }) => {
				setVaultFile("NoteA.md", initial);
				const resolvers = [];
				setVaultReadHandler(() => new Promise((resolve) => resolvers.push(resolve)));

				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(15, 19);
				controller.handleExternalFileModify("NoteA.md"); // Session 1 read
				controller.handleConnectCommand(leafA.editor);

				controller.cancel("user-cancel", false);
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");

				// Start Session 2 before Session 1's stale read resolves
				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				assert.equal(controller.getDebugSnapshot().status, "source_selected");

				// Session 1's stale read resolves with diverged text -> MUST NOT cancel Session 2!
				resolvers[0]("STALE DIVERGED TEXT FROM SESSION 1");
				await flushMicrotasks();
				assert.equal(controller.getDebugSnapshot().status, "source_selected");
				assert.equal(insertedArrows.length, 0);

				// Session 2 commits synchronously (no pending read for Session 2)
				leafA.select(15, 19);
				controller.handleConnectCommand(leafA.editor);
				assert.equal(insertedArrows.length, 1);
				assert.equal(controller.getDebugSnapshot().status, "idle");
			}
		);

		// B. Note switch while validation is pending blocks commit and releases ownership
		await withControllerHarness(
			{ docA: initial },
			async ({ controller, leafA, leafB, setActiveLeaf, setVaultFile, setVaultReadHandler, insertedArrows }) => {
				setVaultFile("NoteA.md", initial);
				const resolvers = [];
				setVaultReadHandler(() => new Promise((resolve) => resolvers.push(resolve)));

				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(15, 19);
				controller.handleExternalFileModify("NoteA.md");
				controller.handleConnectCommand(leafA.editor);

				setActiveLeaf(leafB);
				controller.handleWorkspaceChange("active-leaf-change");
				resolvers[0](initial);
				await flushMicrotasks();
				assert.equal(leafA.getDoc(), initial);
				assert.equal(insertedArrows.length, 0);
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");
			}
		);

		// C. Editor replacement while validation is pending blocks commit and releases old editor
		await withControllerHarness(
			{ docA: initial },
			async ({ controller, leafA, setVaultFile, setVaultReadHandler, insertedArrows }) => {
				setVaultFile("NoteA.md", initial);
				const resolvers = [];
				setVaultReadHandler(() => new Promise((resolve) => resolvers.push(resolve)));

				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(15, 19);
				controller.handleExternalFileModify("NoteA.md");
				controller.handleConnectCommand(leafA.editor);

				const { oldView } = leafA.replaceEditorView();
				controller.handleWorkspaceChange("layout-change");
				resolvers[0](initial);
				await flushMicrotasks();
				assert.equal(leafA.getDoc(), initial);
				assert.equal(insertedArrows.length, 0);
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(oldView.state.facet(moreArrowsMutationGuardActiveFacet), false);
			}
		);
	});

	test("S05-F02: atomic mutation outcomes (throw-before-apply, apply-then-throw, silent no-op, indeterminate, post-commit ownership fail, duplicate confirm, undo/redo)", async () => {
		const initial = "Alpha connects Beta and Gamma.";

		// 1. Dispatch throws BEFORE applying transaction -> NOT_COMMITTED, doc unchanged, session preserved for revalidation
		await withControllerHarness(
			{ docA: initial },
			async ({ controller, leafA, insertedArrows }) => {
				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(15, 19);
				leafA.setDispatchBehavior((spec, runDefault) => {
					if (spec?.changes) throw new Error("Pre-apply host throw");
					return runDefault(spec);
				});
				controller.handleConnectCommand(leafA.editor);
				assert.equal(leafA.getDoc(), initial);
				assert.equal(insertedArrows.length, 0);
				assert.equal(controller.getDebugSnapshot().status, "source_selected");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "anchor_select");

				// Heal dispatch -> revalidates and commits cleanly on retry
				leafA.setDispatchBehavior(null);
				controller.handleConnectCommand(leafA.editor);
				assert.ok(leafA.getDoc().includes("{a1|"));
				assert.equal(insertedArrows.length, 1);
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");
			}
		);

		// 2. Dispatch APPLIES expected transaction and THEN throws (Connect + Reconnect) -> COMMITTED once, session idle, origin mode restored, isolated undo/redo intact, duplicate confirm is no-op
		await withControllerHarness(
			{ docA: initial },
			async ({ controller, leafA, insertedArrows }) => {
				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(15, 19);
				leafA.setDispatchBehavior((spec, runDefault) => {
					runDefault(spec);
					if (spec?.changes) throw new Error("Post-apply host throw");
				});
				controller.handleConnectCommand(leafA.editor);
				const committedDoc = leafA.getDoc();
				assert.ok(committedDoc.includes("{a1|"));
				assert.equal(insertedArrows.length, 1);
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");
				assert.equal(leafA.viewProxy.state.facet(moreArrowsMutationGuardActiveFacet), false);
				assert.ok(
					controller
						.getDiagnosticsSnapshot()
						.recentEvents.some((e) => e.event === "commit:committed-with-dispatch-error")
				);

				// Duplicate confirmation after already committed operation does NOT duplicate mutation
				leafA.setDispatchBehavior(null);
				leafA.select(0, 0);
				controller.handleConnectCommand(leafA.editor);
				assert.equal(leafA.getDoc(), committedDoc);
				assert.equal(insertedArrows.length, 1);

				// Isolated CM6 Undo/Redo reverts and restores the apply-then-throw commit cleanly
				assert.equal(leafA.undoOnce(), true);
				assert.equal(leafA.getDoc(), initial);
				assert.equal(leafA.redoOnce(), true);
				assert.equal(leafA.getDoc(), committedDoc);

				// Reconnect from Connection Mode: apply-then-throw commits once & restores Connection Mode
				const gFrom = leafA.getDoc().indexOf("Gamma");
				assert.equal(controller.setConnectionMode(leafA.markdownView, true), "connection");
				assert.equal(controller.selectConnectionInView(leafA.markdownView, "a1", 0), true);
				controller.handleMoveTargetSelected();
				leafA.select(gFrom, gFrom + 5);
				leafA.setDispatchBehavior((spec, runDefault) => {
					runDefault(spec);
					if (spec?.changes) throw new Error("Post-apply reconnect throw");
				});
				const confirmBtn = leafA.hostEl.querySelector(".more-arrows-connect-confirm");
				confirmBtn.dispatchEvent({ type: "click" });
				assert.ok(leafA.getDoc().includes("{a1|box}Gamma{/a1}"));
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(controller.getInteractionMode(leafA.markdownView), "connection");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "connection_browse");
				assert.equal(isEditorViewEditable(leafA.viewProxy), false);
			}
		);

		// 3. Apply-then-throw followed by ownership restoration failure -> committed once, no duplicate edit, recovery succeeds
		await withControllerHarness(
			{ docA: initial },
			async ({ controller, leafA, getDomHandlers, insertedArrows }) => {
				const handlers = getDomHandlers();
				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(15, 19);
				leafA.setDispatchBehavior((spec, runDefault) => {
					const effs = Array.isArray(spec?.effects) ? spec.effects : spec?.effects ? [spec.effects] : [];
					if (effs.some((e) => e?.value && typeof e.value === "object" && "compartment" in e.value)) {
						throw new Error("Ownership release failed");
					}
					runDefault(spec);
					if (spec?.changes) throw new Error("Post-apply host throw");
				});
				controller.handleConnectCommand(leafA.editor);
				const committedDoc = leafA.getDoc();
				assert.ok(committedDoc.includes("{a1|"));
				assert.equal(insertedArrows.length, 1);
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(controller.getOwnershipRecoveryState().pendingReleaseCount, 1);

				leafA.setDispatchBehavior(null);
				handlers.focus({}, leafA.viewProxy);
				assert.equal(controller.getOwnershipRecoveryState().pendingReleaseCount, 0);
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");
				assert.equal(leafA.getDoc(), committedDoc);
			}
		);

		// 4. Divergent / indeterminate post-dispatch document state -> INDETERMINATE invalidates operation, blocks retry/rollback
		await withControllerHarness(
			{ docA: initial },
			async ({ controller, leafA, insertedArrows }) => {
				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(15, 19);
				leafA.setDispatchBehavior((spec, runDefault) => {
					if (spec?.changes) {
						// Mutate to a divergent partial document (neither beforeDoc nor expectedAfterDoc)
						runDefault({ changes: { from: 0, to: 5, insert: "PARTIAL_CORRUPT" } });
						throw new Error("Partial host mutation");
					}
					return runDefault(spec);
				});
				controller.handleConnectCommand(leafA.editor);
				const divergentDoc = leafA.getDoc();
				assert.ok(divergentDoc.startsWith("PARTIAL_CORRUPT"));
				assert.equal(insertedArrows.length, 0);
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");
				assert.ok(
					controller
						.getDiagnosticsSnapshot()
						.recentEvents.some((e) => e.event === "commit:indeterminate")
				);

				// Further confirm does NOT retry, overwrite, or roll back
				leafA.setDispatchBehavior(null);
				leafA.select(0, 0);
				controller.handleConnectCommand(leafA.editor);
				assert.equal(leafA.getDoc(), divergentDoc);
				assert.equal(insertedArrows.length, 0);
			}
		);

		// 5. Existing callers (applyAtomicTextChangesWithOutcome, executeEditArrow, executeDeleteArrow, handleDiagnosticsRepairCommit) handle COMMITTED / NOT_COMMITTED / INDETERMINATE safely
		await withControllerHarness(
			{ docA: "{a1|#ff0000}Alpha connects Beta {a1}." },
			async ({ controller, leafA }) => {
				// Direct outcome check for silent no-op -> NOT_COMMITTED
				leafA.setDispatchBehavior(() => {});
				const noOpOutcome = applyAtomicTextChangesWithOutcome(leafA.editor, [
					{ from: 0, to: 0, insert: "X" }
				]);
				assert.equal(noOpOutcome.status, "NOT_COMMITTED");
				assert.equal(noOpOutcome.reason, "unmodified-after-dispatch");

				// executeEditArrow on divergent dispatch -> "indeterminate"
				leafA.setDispatchBehavior((spec, runDefault) => {
					if (spec?.changes) {
						runDefault({ changes: { from: 0, to: 1, insert: "{" } });
						runDefault({ changes: { from: 0, to: 0, insert: "DIVERGED " } });
					}
				});
				const editIndet = executeEditArrow(
					leafA.editor,
					"a1",
					{ id: "a2", arrowType: "margin", color: "#22c55e" },
					"a2"
				);
				assert.equal(editIndet, "indeterminate");

				// executeDeleteArrow on apply-then-throw -> true (COMMITTED verified)
				leafA.setDispatchBehavior((spec, runDefault) => {
					runDefault(spec);
					if (spec?.changes) throw new Error("Delete post-apply throw");
				});
				const deleted = executeDeleteArrow(leafA.editor, "a1");
				assert.equal(deleted, true);
				assert.equal(leafA.getDoc().includes("{a1"), false);

				// handleDiagnosticsRepairCommit on silent no-op -> fails closed
				leafA.setDispatchBehavior(null);
				leafA.edit({ from: 0, to: leafA.getDoc().length, insert: "Orphan {o1} here." });
				const report = analyzeDocumentArrows(leafA.getDoc());
				const orphanDiag = report.diagnostics.find((d) => d.code === "orphan-end");
				assert.ok(orphanDiag);
				leafA.setDispatchBehavior(() => {});
				const repairRes = controller.handleDiagnosticsRepairCommit(leafA.editor, {
					kind: "remove-orphan-end",
					arrowId: "o1",
					token: orphanDiag.tokens[0]
				});
				assert.equal(repairRes.ok, false);
				assert.ok(leafA.getDoc().includes("{o1}"));
			}
		);
	});

	test("Class A & B (S05-F01a/b): sync read throw, lookup throw, non-string resolve, earlier fail then match, deadline timeout, before/at expiration races, and timer cleanup", async () => {
		const initial = "Alpha connects Beta and Gamma.";

		// A1. Synchronous throw inside vault.cachedRead prevents unsafe commit and records error diagnostic
		await withControllerHarness(
			{ docA: initial },
			async ({ controller, leafA, setVaultFile, setVaultReadHandler, insertedArrows }) => {
				setVaultFile("NoteA.md", initial);
				setVaultReadHandler(() => {
					throw new Error("Synchronous vault read crash");
				});

				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(15, 19);
				const confirmBtn = leafA.hostEl.querySelector(".more-arrows-connect-confirm");
				controller.handleExternalFileModify("NoteA.md");
				assert.equal(controller.getDebugSnapshot().status, "idle");
				confirmBtn?.dispatchEvent({ type: "click" });

				assert.equal(leafA.getDoc(), initial);
				assert.equal(insertedArrows.length, 0);
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");
				const ev = controller
					.getDiagnosticsSnapshot()
					.recentEvents.find((e) => e.event === "external-validation:read-sync-threw");
				assert.ok(ev);
				assert.equal(ev.errorCode, "EXTERNAL_READ_EXCEPTION");
				assert.equal(ev.exceptionOccurred, true);
				assert.equal("errorMessage" in ev, false);

				// Async pending read 1 + sync throw on read 2 during wait + late matching resolve on read 1 -> zero commit
				let readCalls = 0;
				let resolveFirst = null;
				setVaultReadHandler(() => {
					readCalls += 1;
					if (readCalls === 1) {
						return new Promise((resolve) => {
							resolveFirst = resolve;
						});
					}
					throw new Error("Overlap read 2 sync crash");
				});
				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(15, 19);
				const confirmBtn2 = leafA.hostEl.querySelector(".more-arrows-connect-confirm");
				controller.handleExternalFileModify("NoteA.md"); // Read 1 pending
				confirmBtn2?.dispatchEvent({ type: "click" }); // Waiting on Read 1
				controller.handleExternalFileModify("NoteA.md"); // Read 2 throws synchronously
				assert.equal(controller.getDebugSnapshot().status, "idle");
				resolveFirst?.(initial);
				await flushMicrotasks();
				assert.equal(leafA.getDoc(), initial);
				assert.equal(insertedArrows.length, 0);
			}
		);

		// A2. Synchronous throw inside vault.getAbstractFileByPath cancels safely without committing
		await withControllerHarness(
			{ docA: initial },
			async ({ controller, leafA, setVaultLookupOverride, insertedArrows }) => {
				setVaultLookupOverride(() => {
					throw new Error("Vault path lookup failure");
				});
				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(15, 19);
				const confirmBtn = leafA.hostEl.querySelector(".more-arrows-connect-confirm");
				controller.handleExternalFileModify("NoteA.md");
				confirmBtn?.dispatchEvent({ type: "click" });
				assert.equal(leafA.getDoc(), initial);
				assert.equal(insertedArrows.length, 0);
				assert.equal(controller.getDebugSnapshot().status, "idle");
				const ev = controller
					.getDiagnosticsSnapshot()
					.recentEvents.find((e) => e.event === "external-validation:sync-error");
				assert.ok(ev);
				assert.equal(ev.errorCode, "EXTERNAL_LOOKUP_EXCEPTION");
				assert.equal(ev.exceptionOccurred, true);
				assert.equal("errorMessage" in ev, false);
			}
		);

		// A3. Earlier rejection followed by matching read does NOT allow commit
		await withControllerHarness(
			{ docA: initial },
			async ({ controller, leafA, setVaultFile, setVaultReadHandler, insertedArrows }) => {
				setVaultFile("NoteA.md", initial);
				let callIdx = 0;
				const deferred = [];
				setVaultReadHandler(() => {
					callIdx += 1;
					if (callIdx === 1) {
						return Promise.reject(new Error("First read rejected async"));
					}
					return new Promise((resolve) => deferred.push(resolve));
				});

				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(15, 19);
				const confirmBtn = leafA.hostEl.querySelector(".more-arrows-connect-confirm");
				controller.handleExternalFileModify("NoteA.md"); // rejects async
				controller.handleExternalFileModify("NoteA.md"); // pending deferred
				confirmBtn?.dispatchEvent({ type: "click" });

				await flushMicrotasks();
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(insertedArrows.length, 0);

				deferred[0]?.(initial);
				await flushMicrotasks();
				confirmBtn?.dispatchEvent({ type: "click" });
				assert.equal(leafA.getDoc(), initial);
				assert.equal(insertedArrows.length, 0);
			}
		);

		// A4. Non-string resolution from cachedRead fails closed cleanly
		await withControllerHarness(
			{ docA: initial },
			async ({ controller, leafA, setVaultFile, setVaultReadHandler, insertedArrows }) => {
				setVaultFile("NoteA.md", initial);
				setVaultReadHandler(() => Promise.resolve(undefined));
				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(15, 19);
				const confirmBtn = leafA.hostEl.querySelector(".more-arrows-connect-confirm");
				controller.handleExternalFileModify("NoteA.md");
				await flushMicrotasks();
				confirmBtn?.dispatchEvent({ type: "click" });
				assert.equal(leafA.getDoc(), initial);
				assert.equal(insertedArrows.length, 0);
				assert.equal(controller.getDebugSnapshot().status, "idle");
			}
		);

		// B1. Never-settling vault read expires cleanly at EXTERNAL_VALIDATION_WAIT_TIMEOUT_MS,
		// additional read & duplicate confirm do NOT extend deadline, and late settlement is ignored
		await withControllerHarness(
			{ docA: initial },
			async ({ controller, fakeWindow, leafA, setVaultFile, setVaultReadHandler, insertedArrows }) => {
				setVaultFile("NoteA.md", initial);
				const resolvers = [];
				setVaultReadHandler(() => new Promise((resolve) => resolvers.push(resolve)));

				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(15, 19);
				controller.handleExternalFileModify("NoteA.md"); // never-settling Read 1
				controller.handleConnectCommand(leafA.editor); // starts 1500ms deadline
				const timersAfterWait = fakeWindow.pendingTimerCount();
				assert.ok(timersAfterWait >= 1);

				// Advance 1000ms (< 1500ms): additional read & duplicate confirm arrive; deadline MUST stay 1500ms total
				fakeWindow.advanceTime(1000);
				controller.handleExternalFileModify("NoteA.md"); // Read 2 at t+1000
				controller.handleConnectCommand(leafA.editor); // duplicate confirm
				assert.equal(controller.getDebugSnapshot().status, "source_selected");
				assert.equal(insertedArrows.length, 0);

				// Advance remaining 500ms -> total 1500ms reaches original deadline -> expires safely without committing!
				fakeWindow.advanceTime(EXTERNAL_VALIDATION_WAIT_TIMEOUT_MS - 1000);
				assert.equal(leafA.getDoc(), initial);
				assert.equal(insertedArrows.length, 0);
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");
				const timeoutEv = controller
					.getDiagnosticsSnapshot()
					.recentEvents.find((e) => e.event === "external-validation:timeout");
				assert.ok(timeoutEv);
				assert.equal(timeoutEv.errorCode, "EXTERNAL_VALIDATION_TIMEOUT");
				assert.equal("errorMessage" in timeoutEv, false);

				// Start replacement session before late settlement from expired session resolves
				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				const session2DocBefore = leafA.getDoc();
				resolvers[0](initial);
				resolvers[1]("DIVERGED LATE FROM EXPIRED SESSION");
				await flushMicrotasks();
				// Replacement session untouched & stale completion ignored!
				assert.equal(controller.getDebugSnapshot().status, "source_selected");
				assert.equal(leafA.getDoc(), session2DocBefore);
				assert.equal(insertedArrows.length, 0);

				controller.destroy();
				assert.equal(fakeWindow.pendingTimerCount(), 0);
			}
		);

		// B2. Resolution strictly BEFORE expiration commits once and clears timer cleanly; synchronous fast-path adds 0 timers
		await withControllerHarness(
			{ docA: initial },
			async ({ controller, fakeWindow, leafA, setVaultFile, setVaultReadHandler, insertedArrows }) => {
				setVaultFile("NoteA.md", initial);
				const resolvers = [];
				setVaultReadHandler(() => new Promise((resolve) => resolvers.push(resolve)));

				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(15, 19);
				controller.handleExternalFileModify("NoteA.md");
				controller.handleConnectCommand(leafA.editor);
				// Clear any debounce/sync timers to isolate validation timer count cleanly
				fakeWindow.advanceTime(100);
				assert.equal(fakeWindow.pendingTimerCount(), 1); // ONLY validation deadline timer left

				fakeWindow.advanceTime(EXTERNAL_VALIDATION_WAIT_TIMEOUT_MS - 101); // 1ms before deadline!
				resolvers[0](initial);
				await flushMicrotasks();
				assert.ok(leafA.getDoc().includes("{a1|"));
				assert.equal(insertedArrows.length, 1);
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");
				// Validation deadline timer MUST be cleared immediately upon commit (only post-edit diag/highlight timers remain)
				assert.equal(
					fakeWindow.pendingTimerDelays().includes(EXTERNAL_VALIDATION_WAIT_TIMEOUT_MS),
					false
				);
				fakeWindow.advanceTime(400);
				assert.equal(fakeWindow.pendingTimerCount(), 0);

				// Synchronous commit path (no validation pending) commits immediately with zero validation timers
				const gFrom = leafA.getDoc().indexOf("Gamma");
				const aFrom = leafA.getDoc().indexOf("Alpha");
				leafA.select(gFrom, gFrom + 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(aFrom, aFrom + 5);
				fakeWindow.advanceTime(100);
				assert.equal(fakeWindow.pendingTimerCount(), 0);
				controller.handleConnectCommand(leafA.editor);
				assert.equal(insertedArrows.length, 2);
				assert.equal(
					fakeWindow.pendingTimerDelays().includes(EXTERNAL_VALIDATION_WAIT_TIMEOUT_MS),
					false
				);
				fakeWindow.advanceTime(400);
				assert.equal(fakeWindow.pendingTimerCount(), 0);
			}
		);

		// B3. Exact-deadline race (D13): controlled clock reaches `deadlineAt` BEFORE scheduled setTimeout delivers,
		// pending read resolves with matching content, and drainWaitingCommitIfReady() enforces deadline-wins without commit.
		await withControllerHarness(
			{ docA: initial },
			async ({ controller, fakeWindow, leafA, setVaultFile, setVaultReadHandler, insertedArrows }) => {
				setVaultFile("NoteA.md", initial);
				const resolvers = [];
				setVaultReadHandler(() => new Promise((resolve) => resolvers.push(resolve)));

				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(15, 19);
				controller.handleExternalFileModify("NoteA.md");
				controller.handleConnectCommand(leafA.editor);
				// Drain unrelated short timers; ONLY the 1500ms validation deadline timer remains
				fakeWindow.advanceTime(100);
				assert.equal(fakeWindow.pendingTimerCount(), 1);
				assert.equal(fakeWindow.pendingTimerDelays().includes(EXTERNAL_VALIDATION_WAIT_TIMEOUT_MS), true);

				// Advance clock ONLY to exact deadlineAt WITHOUT firing the scheduled timeout callback
				fakeWindow.advanceClockOnly(EXTERNAL_VALIDATION_WAIT_TIMEOUT_MS - 100);
				// Confirm timeout callback has NOT executed yet and session is still waiting
				assert.equal(fakeWindow.pendingTimerCount(), 1);
				assert.equal(fakeWindow.pendingTimerDelays().includes(EXTERNAL_VALIDATION_WAIT_TIMEOUT_MS), true);
				assert.equal(controller.getDebugSnapshot().status, "source_selected");

				// Now resolve the pending validation with matching content so drainWaitingCommitIfReady() runs BEFORE timer delivery
				resolvers[0](initial);
				await flushMicrotasks();

				// Deadline-wins policy MUST prevent commit, cancel cleanly, and clear the deadline timer
				assert.equal(leafA.getDoc(), initial);
				assert.equal(insertedArrows.length, 0);
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "normal");
				assert.equal(fakeWindow.pendingTimerDelays().includes(EXTERNAL_VALIDATION_WAIT_TIMEOUT_MS), false);
				const timeoutEv = controller
					.getDiagnosticsSnapshot()
					.recentEvents.find((e) => e.event === "external-validation:timeout");
				assert.ok(timeoutEv);
				assert.equal(timeoutEv.errorCode, "EXTERNAL_VALIDATION_TIMEOUT");

				// Start a replacement session and flush any timers to prove late timer delivery cannot affect it
				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				assert.equal(controller.getDebugSnapshot().status, "source_selected");
				fakeWindow.advanceTime(EXTERNAL_VALIDATION_WAIT_TIMEOUT_MS);
				assert.equal(controller.getDebugSnapshot().status, "source_selected");
				assert.equal(leafA.getDoc(), initial);
				assert.equal(insertedArrows.length, 0);
			}
		);

		// B4. Cancel, note switch, editor replacement, and destroy while deadline timer active clean all timers
		for (const action of ["cancel", "note-switch", "editor-replace", "destroy"]) {
			await withControllerHarness(
				{ docA: initial },
				async ({ controller, fakeWindow, leafA, leafB, setActiveLeaf, setVaultFile, setVaultReadHandler, insertedArrows }) => {
					setVaultFile("NoteA.md", initial);
					const resolvers = [];
					setVaultReadHandler(() => new Promise((resolve) => resolvers.push(resolve)));

					leafA.select(0, 5);
					controller.handleConnectCommand(leafA.editor);
					leafA.select(15, 19);
					controller.handleExternalFileModify("NoteA.md");
					controller.handleConnectCommand(leafA.editor);

					if (action === "cancel") {
						controller.cancel("user-cancel", false);
					} else if (action === "note-switch") {
						setActiveLeaf(leafB);
						controller.handleWorkspaceChange("active-leaf-change");
					} else if (action === "editor-replace") {
						leafA.replaceEditorView();
						controller.handleWorkspaceChange("layout-change");
					} else if (action === "destroy") {
						controller.destroy();
					}

					fakeWindow.advanceTime(100);
					assert.equal(fakeWindow.pendingTimerCount(), 0);
					resolvers[0]?.(initial);
					await flushMicrotasks();
					assert.equal(leafA.getDoc(), initial);
					assert.equal(insertedArrows.length, 0);
				}
			);
		}
	});

	test("Class C & D (S05-F02a & Diagnostic Integrity): authoritative CM6 state vs stale wrapper, no-throw missing state, pre/post doc throw, identity change, diagnostics w/o prose, and undo", async () => {
		const initial = "Alpha connects Beta and Gamma.";

		// C1. CM6 mutates document, cm.state becomes null, stale editor.getValue() returns initial, dispatch throws
		// MUST classify as INDETERMINATE (NOT NOT_COMMITTED!) and lock out retry without touching wrapper text
		await withControllerHarness(
			{ docA: initial },
			async ({ controller, leafA, insertedArrows }) => {
				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(15, 19);
				leafA.setStaleWrapperValue(initial);
				const viewRef = leafA.viewProxy;
				leafA.setDispatchBehavior((spec, runDefault) => {
					if (spec?.changes) {
						runDefault(spec);
						viewRef.setStateMissing(true);
						throw new Error("Post-apply host throw with state unavailable");
					}
					return runDefault(spec);
				});
				controller.handleConnectCommand(leafA.editor);

				// Wait: underlying CM6 state ACTUALLY changed even though post-dispatch cm.state was unavailable!
				viewRef.setStateMissing(false);
				const actualUnderlyingDoc = viewRef.getCmState().doc.toString();
				assert.notEqual(actualUnderlyingDoc, initial);
				assert.equal(insertedArrows.length, 0);
				assert.equal(controller.getDebugSnapshot().status, "idle");

				const indetEv = controller
					.getDiagnosticsSnapshot()
					.recentEvents.find((e) => e.event === "commit:indeterminate");
				assert.ok(indetEv);
				assert.equal(indetEv.mutationOutcome, "INDETERMINATE");
				assert.equal(indetEv.authoritativeAvailable, false);
				assert.equal(indetEv.authoritativeSource, "cm6");
				assert.equal(indetEv.operation, "connect");
				assert.equal(typeof indetEv.sessionId, "number");
				assert.equal(indetEv.errorCode, "AUTHORITATIVE_STATE_UNAVAILABLE");
				assert.equal(indetEv.exceptionOccurred, true);
				assert.equal("errorMessage" in indetEv, false);

				// Direct helper outcome check: MUST be INDETERMINATE even with stale wrapper returning beforeDoc
				leafA.setStaleWrapperValue(viewRef.getCmState().doc.toString());
				const directOutcome = applyAtomicTextChangesWithOutcome(leafA.editor, [
					{ from: 0, to: 1, insert: "{" }
				]);
				assert.equal(directOutcome.status, "INDETERMINATE");
				assert.equal(directOutcome.authoritativeSource, "cm6");
				assert.equal(directOutcome.authoritativeAvailable, false);
				assert.equal(directOutcome.reason, "doc-unreadable-after-dispatch");
			}
		);

		// C2. State unavailable AFTER dispatch WITHOUT an exception -> INDETERMINATE
		await withControllerHarness(
			{ docA: initial },
			async ({ leafA }) => {
				leafA.setStaleWrapperValue(initial);
				const viewRef = leafA.viewProxy;
				leafA.setDispatchBehavior((spec, runDefault) => {
					runDefault(spec);
					viewRef.setStateMissing(true);
				});
				const outcome = applyAtomicTextChangesWithOutcome(leafA.editor, [
					{ from: 0, to: 5, insert: "Omega" }
				]);
				assert.equal(outcome.status, "INDETERMINATE");
				assert.equal(outcome.threw, false);
				assert.equal(outcome.authoritativeSource, "cm6");
				assert.equal(outcome.authoritativeAvailable, false);
				assert.equal(outcome.reason, "doc-unreadable-after-dispatch");
			}
		);

		// C3. Authoritative document access itself throws before vs after dispatch
		await withControllerHarness(
			{ docA: initial },
			async ({ leafA }) => {
				// Before dispatch -> NOT_COMMITTED without calling dispatch
				leafA.viewProxy.setStateDocThrow("Pre-dispatch doc getter failure");
				const preThrow = applyAtomicTextChangesWithOutcome(leafA.editor, [
					{ from: 0, to: 5, insert: "Omega" }
				]);
				assert.equal(preThrow.status, "NOT_COMMITTED");
				assert.equal(preThrow.threw, true);
				assert.equal(preThrow.reason, "doc-unreadable-before-dispatch");
				assert.equal(preThrow.errorCode, "AUTHORITATIVE_STATE_UNAVAILABLE");
				assert.equal("errorMessage" in preThrow, false);

				// After dispatch -> INDETERMINATE
				leafA.viewProxy.setStateDocThrow(null);
				leafA.setDispatchBehavior((spec, runDefault) => {
					runDefault(spec);
					leafA.viewProxy.setStateDocThrow("Post-dispatch doc getter failure");
				});
				const postThrow = applyAtomicTextChangesWithOutcome(leafA.editor, [
					{ from: 0, to: 5, insert: "Omega" }
				]);
				assert.equal(postThrow.status, "INDETERMINATE");
				assert.equal(postThrow.threw, true);
				assert.equal(postThrow.authoritativeAvailable, false);
				assert.equal(postThrow.reason, "doc-unreadable-after-dispatch");
				assert.equal(postThrow.errorCode, "AUTHORITATIVE_STATE_UNAVAILABLE");
				assert.equal("errorMessage" in postThrow, false);
			}
		);

		// C4. Editor view identity OR document identity changes during dispatch -> INDETERMINATE
		await withControllerHarness(
			{ docA: initial },
			async ({ controller, leafA, makeLeafHarness, insertedArrows }) => {
				// (a) Editor CM view swapped during dispatch
				const alienLeaf = makeLeafHarness("leaf-alien", "Other.md", "Completely different note.");
				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(15, 19);
				leafA.setDispatchBehavior((spec, runDefault) => {
					if (spec?.changes) {
						runDefault(spec);
						leafA.swapEditorViewWithoutLifecycle(alienLeaf.viewProxy);
					} else {
						runDefault(spec);
					}
				});
				controller.handleConnectCommand(leafA.editor);
				assert.equal(insertedArrows.length, 0);
				assert.equal(controller.getDebugSnapshot().status, "idle");
				const ev1 = controller
					.getDiagnosticsSnapshot()
					.recentEvents.find((e) => e.event === "commit:indeterminate");
				assert.ok(ev1);
				assert.equal(ev1.mutationReason, "authoritative-identity-changed");
			}
		);

		await withControllerHarness(
			{ docA: initial },
			async ({ controller, leafA, insertedArrows }) => {
				// (b) Document file path changed mid-dispatch
				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(15, 19);
				leafA.setDispatchBehavior((spec, runDefault) => {
					if (spec?.changes) {
						runDefault(spec);
						leafA.setFilePath("RenamedMidDispatch.md");
					} else {
						runDefault(spec);
					}
				});
				controller.handleConnectCommand(leafA.editor);
				assert.equal(insertedArrows.length, 0);
				assert.equal(controller.getDebugSnapshot().status, "idle");
				const ev2 = controller
					.getDiagnosticsSnapshot()
					.recentEvents.find((e) => e.event === "commit:indeterminate");
				assert.ok(ev2);
				assert.equal(ev2.mutationReason, "authoritative-identity-changed");
			}
		);

		// C5. Non-CM6 compatibility wrapper path preserved consistently without source mixing
		{
			let doc = "Hello World";
			const wrapperEditor = {
				cm: {
					dispatch(spec) {
						if (spec?.changes?.length) {
							doc = doc.slice(0, spec.changes[0].from) + spec.changes[0].insert + doc.slice(spec.changes[0].to);
						}
					}
				},
				getValue: () => doc
			};
			const okWrapper = applyAtomicTextChangesWithOutcome(wrapperEditor, [
				{ from: 0, to: 5, insert: "Hi" }
			]);
			assert.equal(okWrapper.status, "COMMITTED");
			assert.equal(okWrapper.authoritativeSource, "editor-wrapper");
			assert.equal(okWrapper.authoritativeAvailable, true);
			assert.equal(doc, "Hi World");
		}

		// D1. Structured Diagnostic Event integrity for COMMITTED-with-dispatch-error (controlled errorCode, zero raw exception prose)
		await withControllerHarness(
			{ docA: "SecretProseAlpha connects SecretProseBeta and Gamma." },
			async ({ controller, leafA, insertedArrows }) => {
				const aFrom = leafA.getDoc().indexOf("SecretProseAlpha");
				const bFrom = leafA.getDoc().indexOf("SecretProseBeta");
				leafA.select(aFrom, aFrom + "SecretProseAlpha".length);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(bFrom, bFrom + "SecretProseBeta".length);
				leafA.setDispatchBehavior((spec, runDefault) => {
					runDefault(spec);
					if (spec?.changes) {
						throw new Error("PostApplySpecificDiagnosticErr " + leafA.getDoc());
					}
				});
				controller.handleConnectCommand(leafA.editor);

				assert.equal(insertedArrows.length, 1);
				const diagSnap = controller.getDiagnosticsSnapshot();
				const committedErrEv = diagSnap.recentEvents.find(
					(e) => e.event === "commit:committed-with-dispatch-error"
				);
				assert.ok(committedErrEv);
				assert.equal(committedErrEv.mutationOutcome, "COMMITTED");
				assert.equal(committedErrEv.authoritativeAvailable, true);
				assert.equal(committedErrEv.authoritativeSource, "cm6");
				assert.equal(committedErrEv.operation, "connect");
				assert.equal(typeof committedErrEv.sessionId, "number");
				assert.equal(committedErrEv.exceptionOccurred, true);
				assert.equal(committedErrEv.errorCode, "DISPATCH_EXCEPTION");
				assert.equal("errorMessage" in committedErrEv, false);

				const storedJson = JSON.stringify(diagSnap);
				const debugJson = JSON.stringify(controller.getDebugSnapshot());
				const formatted = formatConnectDiagnostics(diagSnap);
				assert.match(formatted, /errCode=DISPATCH_EXCEPTION/);
				assert.match(formatted, /exc=true/);
				assert.match(formatted, /outcome=COMMITTED/);
				for (const surface of [storedJson, debugJson, formatted]) {
					assert.equal(surface.includes("SecretProseAlpha"), false);
					assert.equal(surface.includes("SecretProseBeta"), false);
					assert.equal(surface.includes("PostApplySpecificDiagnosticErr"), false);
				}

				// Single-step isolated CM6 undo/redo works cleanly
				assert.equal(leafA.undoOnce(), true);
				assert.equal(leafA.getDoc(), "SecretProseAlpha connects SecretProseBeta and Gamma.");
				assert.equal(leafA.redoOnce(), true);
				assert.ok(leafA.getDoc().includes("{a1|"));
			}
		);
	});

	test("D11–D12 Adversarial Diagnostic Privacy Verification: trust boundary strips arbitrary exception data across storage, debug snapshot, and formatted/clipboard output", async () => {
		const assertNoSentinelsInSurfaces = (controller, sentinels) => {
			const diagSnap = controller.getDiagnosticsSnapshot();
			const debugSnap = controller.getDebugSnapshot();
			const formatted = formatConnectDiagnostics(diagSnap);
			const storedJson = JSON.stringify(diagSnap);
			const debugJson = JSON.stringify(debugSnap);
			for (const sentinel of sentinels) {
				assert.equal(storedJson.includes(sentinel), false, `Sentinel leaked in storage: ${sentinel}`);
				assert.equal(debugJson.includes(sentinel), false, `Sentinel leaked in debug snapshot: ${sentinel}`);
				assert.equal(formatted.includes(sentinel), false, `Sentinel leaked in formatted/clipboard output: ${sentinel}`);
			}
			return { diagSnap, formatted };
		};

		// 1. Direct runtime trust-boundary unit verification (sanitizeDiagnosticEventMetadata)
		{
			const adversarialMeta = {
				operation: "connect",
				sessionId: 42,
				mutationOutcome: "COMMITTED",
				mutationReason: "verified-after-dispatch",
				authoritativeSource: "cm6",
				authoritativeAvailable: true,
				exceptionOccurred: true,
				errorCode: "CUSTOM_SENTINEL_ERR_CODE_SecretVault",
				errorMessage: "Raw message SecretProseAlpha",
				stack: "Error: SecretStackTrace\n at SecretFile.md:1",
				cause: { message: "SecretCausePayload" },
				name: "SecretCustomErrorName",
				noteContent: "Full secret note body",
				extraUntrustedKey: "SecretExtraField"
			};
			const clean = sanitizeDiagnosticEventMetadata(adversarialMeta);
			assert.equal(clean.operation, "connect");
			assert.equal(clean.sessionId, 42);
			assert.equal(clean.mutationOutcome, "COMMITTED");
			assert.equal(clean.exceptionOccurred, true);
			assert.equal(clean.errorCode, "UNCLASSIFIED_HOST_EXCEPTION");
			const cleanJson = JSON.stringify(clean);
			for (const forbidden of [
				"SecretVault",
				"SecretProseAlpha",
				"SecretStackTrace",
				"SecretFile.md",
				"SecretCausePayload",
				"SecretCustomErrorName",
				"Full secret note body",
				"SecretExtraField",
				"errorMessage",
				"stack",
				"cause"
			]) {
				assert.equal(cleanJson.includes(forbidden), false);
			}
			// Non-object / null / primitive metadata fails safe to empty object
			assert.deepEqual(sanitizeDiagnosticEventMetadata(null), {});
			assert.deepEqual(sanitizeDiagnosticEventMetadata("SecretRawString"), {});
			assert.deepEqual(sanitizeDiagnosticEventMetadata(["SecretArray"]), {});
		}

		// 2. Adversarial exception payloads through Connect (COMMITTED apply-then-throw & INDETERMINATE)
		const adversarialThrowFactories = [
			{
				label: "full-note-message",
				sentinel: "SENTINEL_FULL_NOTE",
				make: (doc) => new Error(`Host crash: ${doc}`)
			},
			{
				label: "fragment-short",
				sentinel: "FRAG_SHORT_42",
				make: () => new Error("FRAG_SHORT_42")
			},
			{
				label: "multiline-note",
				sentinel: "SENTINEL_LINE_2",
				make: () => new Error("Line 1\nSENTINEL_LINE_2\nLine 3")
			},
			{
				label: "long-message-over-240",
				sentinel: "SENTINEL_TAIL_SECRET",
				make: () => new Error("x".repeat(320) + " SENTINEL_TAIL_SECRET")
			},
			{
				label: "unicode-non-ascii",
				sentinel: "ลับเฉพาะ-日本語-비밀",
				make: () => new Error("Crash: ลับเฉพาะ-日本語-비밀")
			},
			{
				label: "arbitrary-thrown-string",
				sentinel: "SENTINEL_RAW_STRING",
				make: () => "SENTINEL_RAW_STRING thrown directly"
			},
			{
				label: "arbitrary-thrown-object",
				sentinel: "SENTINEL_RAW_OBJ",
				make: () => ({ secret: "SENTINEL_RAW_OBJ", toString: () => "SENTINEL_RAW_OBJ" })
			},
			{
				label: "custom-name-code-stack-cause",
				sentinel: "SENTINEL_CUSTOM_META",
				make: () => {
					const err = new Error("Generic wrapper");
					err.name = "SENTINEL_CUSTOM_META_NAME";
					err.code = "SENTINEL_CUSTOM_META_CODE";
					err.stack = "SENTINEL_CUSTOM_META_STACK\n at Secret.md:10";
					err.cause = new Error("SENTINEL_CUSTOM_META_CAUSE");
					return err;
				}
			}
		];

		for (const payload of adversarialThrowFactories) {
			const doc = `Alpha ${payload.sentinel} connects Beta and Gamma.`;
			await withControllerHarness(
				{ docA: doc },
				async ({ controller, leafA, insertedArrows }) => {
					const aFrom = doc.indexOf("Alpha");
					const bFrom = doc.indexOf("Beta");
					leafA.select(aFrom, aFrom + 5);
					controller.handleConnectCommand(leafA.editor);
					leafA.select(bFrom, bFrom + 4);
					leafA.setDispatchBehavior((spec, runDefault) => {
						runDefault(spec);
						if (spec?.changes) {
							throw payload.make(leafA.getDoc());
						}
					});
					controller.handleConnectCommand(leafA.editor);

					assert.equal(insertedArrows.length, 1, `Expected single commit for ${payload.label}`);
					const { diagSnap, formatted } = assertNoSentinelsInSurfaces(controller, [
						payload.sentinel,
						"SENTINEL_CUSTOM_META_NAME",
						"SENTINEL_CUSTOM_META_CODE",
						"SENTINEL_CUSTOM_META_STACK",
						"SENTINEL_CUSTOM_META_CAUSE"
					]);
					const ev = diagSnap.recentEvents.find(
						(e) => e.event === "commit:committed-with-dispatch-error"
					);
					assert.ok(ev, `Expected diagnostic event for ${payload.label}`);
					assert.equal(ev.errorCode, "DISPATCH_EXCEPTION");
					assert.equal(ev.exceptionOccurred, true);
					assert.equal(ev.mutationOutcome, "COMMITTED");
					assert.equal(ev.authoritativeSource, "cm6");
					assert.equal(ev.authoritativeAvailable, true);
					assert.match(formatted, /errCode=DISPATCH_EXCEPTION/);
				}
			);
		}

		// 3. Connect INDETERMINATE with adversarial exception & missing state
		await withControllerHarness(
			{ docA: "Alpha SENTINEL_INDET connects Beta." },
			async ({ controller, leafA, insertedArrows }) => {
				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				const bFrom = leafA.getDoc().indexOf("Beta");
				leafA.select(bFrom, bFrom + 4);
				const viewRef = leafA.viewProxy;
				leafA.setDispatchBehavior((spec, runDefault) => {
					if (spec?.changes) {
						runDefault(spec);
						viewRef.setStateMissing(true);
						throw new Error("Host crash SENTINEL_INDET " + viewRef.getCmState().doc.toString());
					}
					return runDefault(spec);
				});
				controller.handleConnectCommand(leafA.editor);
				assert.equal(insertedArrows.length, 0);
				const { diagSnap, formatted } = assertNoSentinelsInSurfaces(controller, ["SENTINEL_INDET"]);
				const ev = diagSnap.recentEvents.find((e) => e.event === "commit:indeterminate");
				assert.ok(ev);
				assert.equal(ev.errorCode, "AUTHORITATIVE_STATE_UNAVAILABLE");
				assert.equal(ev.exceptionOccurred, true);
				assert.equal(ev.authoritativeAvailable, false);
				assert.match(formatted, /errCode=AUTHORITATIVE_STATE_UNAVAILABLE/);
			}
		);

		// 4. Reconnect dispatch apply-then-throw with adversarial note prose
		await withControllerHarness(
			{ docA: "{a1|#ff0000|box}Alpha{/a1} SENTINEL_RECONNECT {a1|box}Beta{/a1} and Gamma." },
			async ({ controller, leafA }) => {
				const docBefore = leafA.getDoc();
				const gFrom = docBefore.indexOf("Gamma");
				assert.equal(controller.setConnectionMode(leafA.markdownView, true), "connection");
				assert.equal(controller.selectConnectionInView(leafA.markdownView, "a1", 0), true);
				controller.handleMoveTargetSelected();
				leafA.select(gFrom, gFrom + 5);
				leafA.setDispatchBehavior((spec, runDefault) => {
					runDefault(spec);
					if (spec?.changes) {
						throw new Error("Reconnect throw: " + leafA.getDoc());
					}
				});
				const confirmBtn = leafA.hostEl.querySelector(".more-arrows-connect-confirm");
				confirmBtn?.dispatchEvent({ type: "click" });

				assert.ok(leafA.getDoc().includes("{a1|box}Gamma{/a1}"));
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "connection_browse");
				const { diagSnap, formatted } = assertNoSentinelsInSurfaces(controller, ["SENTINEL_RECONNECT"]);
				const ev = diagSnap.recentEvents.find(
					(e) => e.event === "reconnect-commit:committed-with-dispatch-error"
				);
				assert.ok(ev);
				assert.equal(ev.operation, "reconnect");
				assert.equal(ev.errorCode, "DISPATCH_EXCEPTION");
				assert.equal(ev.exceptionOccurred, true);
				assert.equal(ev.mutationOutcome, "COMMITTED");
				assert.match(formatted, /errCode=DISPATCH_EXCEPTION/);
			}
		);

		// 5. External validation synchronous throw & asynchronous rejection with adversarial note prose
		await withControllerHarness(
			{ docA: "Alpha SENTINEL_EXT_SYNC connects Beta." },
			async ({ controller, leafA, setVaultFile, setVaultReadHandler, insertedArrows }) => {
				const doc = leafA.getDoc();
				setVaultFile("NoteA.md", doc);
				setVaultReadHandler(() => {
					throw new Error("Sync read crash: " + doc);
				});
				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				const bFrom = doc.indexOf("Beta");
				leafA.select(bFrom, bFrom + 4);
				controller.handleExternalFileModify("NoteA.md");

				assert.equal(insertedArrows.length, 0);
				assert.equal(controller.getDebugSnapshot().status, "idle");
				const { diagSnap, formatted } = assertNoSentinelsInSurfaces(controller, ["SENTINEL_EXT_SYNC"]);
				const ev = diagSnap.recentEvents.find((e) => e.event === "external-validation:read-sync-threw");
				assert.ok(ev);
				assert.equal(ev.errorCode, "EXTERNAL_READ_EXCEPTION");
				assert.equal(ev.exceptionOccurred, true);
				assert.match(formatted, /errCode=EXTERNAL_READ_EXCEPTION/);
			}
		);

		await withControllerHarness(
			{ docA: "Alpha SENTINEL_EXT_ASYNC connects Beta." },
			async ({ controller, leafA, setVaultFile, setVaultReadHandler, insertedArrows }) => {
				const doc = leafA.getDoc();
				setVaultFile("NoteA.md", doc);
				setVaultReadHandler(() => Promise.reject(new Error("Async read reject: " + doc)));
				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				const bFrom = doc.indexOf("Beta");
				leafA.select(bFrom, bFrom + 4);
				controller.handleExternalFileModify("NoteA.md");
				await flushMicrotasks();

				assert.equal(insertedArrows.length, 0);
				assert.equal(controller.getDebugSnapshot().status, "idle");
				const { diagSnap, formatted } = assertNoSentinelsInSurfaces(controller, ["SENTINEL_EXT_ASYNC"]);
				const ev = diagSnap.recentEvents.find((e) => e.event === "external-validation:read-rejected");
				assert.ok(ev);
				assert.equal(ev.errorCode, "EXTERNAL_READ_REJECTED");
				assert.equal(ev.exceptionOccurred, true);
				assert.match(formatted, /errCode=EXTERNAL_READ_REJECTED/);
			}
		);

		// 6. Delete & Repair apply-then-throw with adversarial note prose
		await withControllerHarness(
			{ docA: "{a1|#ff0000|box}Alpha{/a1} SENTINEL_DELETE {a1|box}Beta{/a1}." },
			async ({ controller, leafA }) => {
				assert.equal(controller.setConnectionMode(leafA.markdownView, true), "connection");
				assert.equal(controller.selectConnectionInView(leafA.markdownView, "a1", 0), true);
				leafA.setDispatchBehavior((spec, runDefault) => {
					runDefault(spec);
					if (spec?.changes) {
						throw new Error("Delete crash: " + leafA.getDoc());
					}
				});
				controller.handleDeleteSelected();
				assert.equal(leafA.getDoc().includes("{a1"), false);
				const { diagSnap, formatted } = assertNoSentinelsInSurfaces(controller, ["SENTINEL_DELETE"]);
				const ev = diagSnap.recentEvents.find(
					(e) =>
						e.event === "delete-arrow:committed-with-dispatch-error" ||
						e.event === "delete-branch:committed-with-dispatch-error"
				);
				assert.ok(ev);
				assert.equal(ev.operation, "delete");
				assert.equal(ev.errorCode, "DISPATCH_EXCEPTION");
				assert.equal(ev.exceptionOccurred, true);
				assert.match(formatted, /errCode=DISPATCH_EXCEPTION/);
			}
		);

		await withControllerHarness(
			{ docA: "Orphan SENTINEL_REPAIR {o1} here." },
			async ({ controller, leafA }) => {
				const report = analyzeDocumentArrows(leafA.getDoc());
				const orphanDiag = report.diagnostics.find((d) => d.code === "orphan-end");
				assert.ok(orphanDiag);
				leafA.setDispatchBehavior((spec, runDefault) => {
					runDefault(spec);
					if (spec?.changes) {
						throw new Error("Repair crash: " + leafA.getDoc());
					}
				});
				const repairRes = controller.handleDiagnosticsRepairCommit(leafA.editor, {
					kind: "remove-orphan-end",
					arrowId: "o1",
					token: orphanDiag.tokens[0]
				});
				assert.equal(repairRes.ok, true);
				assert.equal(leafA.getDoc().includes("{o1}"), false);
				const { diagSnap, formatted } = assertNoSentinelsInSurfaces(controller, ["SENTINEL_REPAIR"]);
				const ev = diagSnap.recentEvents.find((e) => e.event === "repair:committed-with-dispatch-error");
				assert.ok(ev);
				assert.equal(ev.operation, "repair");
				assert.equal(ev.errorCode, "DISPATCH_EXCEPTION");
				assert.equal(ev.exceptionOccurred, true);
				assert.match(formatted, /errCode=DISPATCH_EXCEPTION/);
			}
		);
	});
});

describe("Phase 2 Host Input Trust & Exception-safe Recovery (D20-D23)", () => {
	test("Group A & B (D20 Host Input Trust): table-driven complete diagnostic record contract & pointerType positive control", async () => {
		let getterHookCalled = false;
		let toStringHookCalled = false;
		let toPrimitiveHookCalled = false;
		const poisonObj = {
			get message() {
				getterHookCalled = true;
				return "LEAKED_GETTER";
			},
			toString() {
				toStringHookCalled = true;
				return "LEAKED_TOSTRING";
			},
			[Symbol.toPrimitive]() {
				toPrimitiveHookCalled = true;
				return "LEAKED_PRIMITIVE";
			}
		};

		const pointerCases = [
			{ label: "valid mouse", input: "mouse", expected: "mouse" },
			{ label: "valid touch", input: "touch", expected: "touch" },
			{ label: "valid pen", input: "pen", expected: "pen" },
			{ label: "valid unknown", input: "unknown", expected: "unknown" },
			{ label: "null preserves null", input: null, expected: null },
			{ label: "undefined preserves null", input: undefined, expected: null },
			{ label: "empty string preserves null", input: "", expected: null },
			{ label: "synthetic note prose", input: "SecretProseAlpha\nConfidential", expected: "unknown" },
			{ label: "unicode sentinel", input: "ความลับสุดยอด🔒SecretUnicode", expected: "unknown" },
			{ label: "invalid classification string", input: "stylus-v99-SecretProse", expected: "unknown" },
			{ label: "numeric value", input: 12345, expected: "unknown" },
			{ label: "poison object without coercion", input: poisonObj, expected: "unknown" }
		];

		for (const c of pointerCases) {
			assert.equal(sanitizePointerType(c.input), c.expected, `sanitizePointerType failed for ${c.label}`);
		}
		assert.equal(getterHookCalled, false, "sanitizePointerType must not invoke getters");
		assert.equal(toStringHookCalled, false, "sanitizePointerType must not invoke toString");
		assert.equal(toPrimitiveHookCalled, false, "sanitizePointerType must not invoke Symbol.toPrimitive");

		// Complete diagnostic record boundary validation (no spreading, strict types/ranges, throwing getters ignored)
		const throwingRecord = {
			timestamp: "not-an-iso-timestamp SecretStamp",
			event: "bad event with spaces SecretEvent",
			pointerType: "SecretProseAlpha\nConfidential",
			domRangeCount: "99",
			domCollapsed: "false",
			domTextLength: Number.NaN,
			domInActiveEditor: "yes",
			cmFrom: -5,
			cmTo: Number.POSITIVE_INFINITY,
			cmTextLength: 1.5,
			hasFocus: 1,
			isDragging: "true",
			idleEligible: null,
			pillHidden: "no",
			dockHidden: 0,
			pillInVisualViewport: {},
			validationReason: "arbitrary-reason SecretReason",
			sessionStatus: "arbitrary-status SecretStatus",
			errorCode: "CUSTOM_SECRET_CODE",
			operation: "arbitrary-op",
			sessionId: -1,
			unexpectedHostField: "SecretUnexpectedField",
			get secretGetter() {
				getterHookCalled = true;
				return "LEAKED_ENTRY_GETTER";
			}
		};

		const cleanEntry = sanitizeDiagnosticEventEntry(throwingRecord);
		assert.equal(getterHookCalled, false, "sanitizeDiagnosticEventEntry must not read unexpected getters");
		assert.equal(cleanEntry.event, "unknown:event");
		assert.equal(cleanEntry.pointerType, "unknown");
		assert.equal(cleanEntry.domRangeCount, 0);
		assert.equal(cleanEntry.domCollapsed, false);
		assert.equal(cleanEntry.domTextLength, 0);
		assert.equal(cleanEntry.domInActiveEditor, null);
		assert.equal(cleanEntry.cmFrom, null);
		assert.equal(cleanEntry.cmTo, null);
		assert.equal(cleanEntry.cmTextLength, null);
		assert.equal(cleanEntry.hasFocus, false);
		assert.equal(cleanEntry.isDragging, false);
		assert.equal(cleanEntry.idleEligible, false);
		assert.equal(cleanEntry.pillHidden, null);
		assert.equal(cleanEntry.dockHidden, null);
		assert.equal(cleanEntry.pillInVisualViewport, null);
		assert.equal(cleanEntry.validationReason, null);
		assert.equal(cleanEntry.sessionStatus, "idle");
		assert.equal(cleanEntry.errorCode, "UNCLASSIFIED_HOST_EXCEPTION");
		assert.equal("unexpectedHostField" in cleanEntry, false);
		assert.equal("operation" in cleanEntry, false);
		assert.equal("sessionId" in cleanEntry, false);

		// End-to-end Group B positive-control repeat on real controller pointerdown/pointerup/pointercancel/window
		await withControllerHarness(
			{ docA: "SecretProseAlpha connects SecretProseBeta." },
			async ({ controller, fakeWindow, leafA, getDomHandlers }) => {
				const handlers = getDomHandlers();
				const sentinels = [
					"SecretProseAlpha\nConfidential",
					"ความลับสุดยอด🔒SecretUnicode",
					"LEAKED_TOSTRING"
				];

				handlers.pointerdown({ pointerType: sentinels[0] }, leafA.viewProxy);
				handlers.pointerup({ pointerType: sentinels[1] }, leafA.viewProxy);
				handlers.pointerdown({ pointerType: poisonObj }, leafA.viewProxy);
				fakeWindow.dispatchEvent({ type: "pointercancel", pointerType: sentinels[0] });

				const snap = controller.getDiagnosticsSnapshot();
				const formatted = formatConnectDiagnostics(snap);
				const serializedSnap = JSON.stringify(snap);

				assert.equal(toStringHookCalled, false, "host pointerdown must not invoke object toString");
				assert.equal(toPrimitiveHookCalled, false, "host pointerdown must not invoke Symbol.toPrimitive");
				assert.equal(snap.stage4InteractionCounters.lastPointerType, "unknown");
				assert.ok(snap.recentEvents.some((e) => e.event === "pointerdown"));
				assert.ok(snap.recentEvents.some((e) => e.event === "pointerup"));
				assert.ok(snap.recentEvents.some((e) => e.event === "window:pointercancel"));
				for (const ev of snap.recentEvents) {
					assert.ok(
						ev.pointerType === null ||
							ev.pointerType === "mouse" ||
							ev.pointerType === "touch" ||
							ev.pointerType === "pen" ||
							ev.pointerType === "unknown"
					);
				}
				for (const s of sentinels) {
					assert.equal(serializedSnap.includes(s), false, `snapshot leaked sentinel ${s}`);
					assert.equal(formatted.includes(s), false, `formatted output leaked sentinel ${s}`);
				}

				// Legitimate pointer values still retain their meaning
				handlers.pointerdown({ pointerType: "pen" }, leafA.viewProxy);
				const penSnap = controller.getDiagnosticsSnapshot();
				assert.equal(penSnap.stage4InteractionCounters.lastPointerType, "pen");
				assert.equal(penSnap.recentEvents.at(-1)?.pointerType, "pen");
				assert.match(formatConnectDiagnostics(penSnap), /lastPointerType=pen/);
			}
		);
	});

	test("Group C (D21 Exception-safe Recovery): arbitrary thrown values corpus at ownership entry and release", async () => {
		const throwingToString = {
			toString() {
				throw new Error("toString bomb SecretValue");
			}
		};
		const throwingToPrimitive = {
			[Symbol.toPrimitive]() {
				throw new Error("toPrimitive bomb SecretValue");
			}
		};
		const throwingGetters = Object.defineProperties(
			{},
			{
				message: {
					get() {
						throw new Error("message getter bomb");
					}
				},
				name: {
					get() {
						throw new Error("name getter bomb");
					}
				},
				code: {
					get() {
						throw new Error("code getter bomb");
					}
				}
			}
		);
		const revoked = Proxy.revocable({}, {});
		revoked.revoke();

		const thrownCorpus = [
			{ label: "Standard Error", val: new Error("SecretHostError") },
			{ label: "String", val: "SecretRawStringError" },
			{ label: "null", val: null },
			{ label: "undefined", val: undefined },
			{ label: "Number", val: 42 },
			{ label: "Symbol", val: Symbol("secret-sym") },
			{ label: "Object.create(null)", val: Object.create(null) },
			{ label: "throwing toString", val: throwingToString },
			{ label: "throwing Symbol.toPrimitive", val: throwingToPrimitive },
			{ label: "throwing getters", val: throwingGetters },
			{ label: "revoked Proxy", val: revoked.proxy }
		];

		const { Prec } = await import("@codemirror/state");
		const hostLockedExt = Prec.high(globalThis.__maStubEditorView.editable.of(false));
		for (const item of thrownCorpus) {
			// 1. Release failure after entering connection mode (normal exit blocked)
			await withControllerHarness(
				{ docA: "Alpha connects Beta.", hostEditableExtA: hostLockedExt },
				async ({ controller, leafA }) => {
					assert.equal(controller.setConnectionMode(leafA.markdownView, true), "connection");
					leafA.setDispatchBehavior((spec, runDefault) => {
						if (spec?.effects && !spec?.changes) {
							throw item.val;
						}
						return runDefault(spec);
					});

					const modeAfterFail = controller.setConnectionMode(leafA.markdownView, false);
					assert.equal(modeAfterFail, "connection", `release failure (${item.label}) must not lie about Normal Mode`);

					const snap = controller.getDiagnosticsSnapshot();
					assert.equal(snap.interactionState.effectiveOwnership, "connection_browse");
					assert.equal(snap.interactionState.guardInstalled, true);
					assert.equal(snap.interactionState.releasePending, true);
					assert.equal(snap.interactionState.pendingReleaseCount, 1);
					assert.equal(snap.interactionState.lastFailureReason, "dispatch-threw");
					const formatted = formatConnectDiagnostics(snap);
					assert.equal(formatted.includes("SecretHostError"), false);
					assert.equal(formatted.includes("SecretRawStringError"), false);
					assert.equal(formatted.includes("SecretValue"), false);

					// Bounded retries stay bounded (attempts <= 3) then recover when host unblocks
					for (let i = 0; i < 5; i++) {
						controller.handleWorkspaceChange("active-leaf-change");
					}
					const boundedSnap = controller.getDiagnosticsSnapshot();
					assert.equal(boundedSnap.interactionState.pendingReleaseCount, 1);

					leafA.setDispatchBehavior(null);
					assert.equal(controller.setConnectionMode(leafA.markdownView, false), "normal");
					const recovered = controller.getDiagnosticsSnapshot();
					assert.equal(recovered.interactionState.effectiveOwnership, "normal");
					assert.equal(recovered.interactionState.guardInstalled, false);
					assert.equal(recovered.interactionState.pendingReleaseCount, 0);
					// Pre-existing host editable=false preserved after recovery
					assert.equal(recovered.interactionState.effectiveEditable, false);
				}
			);

			// 2. Entry failure (connection_browse entry blocked) fails closed without secondary crash
			await withControllerHarness(
				{ docA: "Alpha connects Beta." },
				async ({ controller, leafA }) => {
					leafA.setDispatchBehavior((spec, runDefault) => {
						if (spec?.effects && !spec?.changes) {
							throw item.val;
						}
						return runDefault(spec);
					});
					const mode = controller.setConnectionMode(leafA.markdownView, true);
					assert.equal(mode, "normal", `entry failure (${item.label}) must fail closed to normal`);
					const snap = controller.getDiagnosticsSnapshot();
					assert.equal(snap.interactionState.effectiveOwnership, "normal");
					assert.equal(snap.interactionState.guardInstalled, false);
					assert.equal(snap.interactionState.lastTransitionOk, false);
					assert.equal(snap.interactionState.lastFailureReason, "dispatch-threw");
				}
			);
		}
	});

	test("Group D (D21 Post-commit Ownership Failure): Connect and Reconnect commit once, acknowledge without replay, and recover cleanly", async () => {
		// 1. Connect commit succeeds, post-commit ownership release throws Object.create(null)
		await withControllerHarness(
			{ docA: "Alpha connects Beta and Gamma." },
			async ({ controller, leafA, insertedArrows }) => {
				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				assert.equal(controller.getDebugSnapshot().status, "source_selected");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "anchor_select");

				leafA.select(15, 19);
				let releaseThrows = 0;
				leafA.setDispatchBehavior((spec, runDefault) => {
					if (spec?.effects && !spec?.changes) {
						releaseThrows += 1;
						throw Object.create(null);
					}
					return runDefault(spec);
				});

				// Must not throw TypeError from String(err)
				controller.handleConnectCommand(leafA.editor);

				const expectedDoc = "{a1|#1e90ff, #60a5fa|straight,box}Alpha{/a1} connects {a1|box}Beta{/a1} and Gamma.";
				assert.equal(leafA.getDoc(), expectedDoc);
				assert.equal(insertedArrows.length, 1);
				assert.equal(releaseThrows >= 1, true);
				assert.equal(controller.getDebugSnapshot().status, "idle");

				const failedSnap = controller.getDiagnosticsSnapshot();
				assert.equal(failedSnap.interactionState.effectiveOwnership, "anchor_select");
				assert.equal(failedSnap.interactionState.guardInstalled, true);
				assert.equal(failedSnap.interactionState.releasePending, true);
				assert.equal(failedSnap.interactionState.pendingReleaseCount, 1);
				assert.equal(failedSnap.interactionState.lastFailureReason, "dispatch-threw");

				// Duplicate confirmation cannot mutate again
				const confirmBtn = leafA.hostEl.querySelector(".more-arrows-connect-confirm");
				confirmBtn?.dispatchEvent({ type: "click" });
				assert.equal(leafA.getDoc(), expectedDoc);
				assert.equal(insertedArrows.length, 1);

				// Restore host dispatch and trigger recovery
				leafA.setDispatchBehavior(null);
				controller.handleWorkspaceChange("layout-change");
				const recoveredSnap = controller.getDiagnosticsSnapshot();
				assert.equal(recoveredSnap.interactionState.effectiveOwnership, "normal");
				assert.equal(recoveredSnap.interactionState.guardInstalled, false);
				assert.equal(recoveredSnap.interactionState.releasePending, false);
				assert.equal(recoveredSnap.interactionState.pendingReleaseCount, 0);
				assert.equal(recoveredSnap.interactionState.effectiveEditable, true);
			}
		);

		// 2. Reconnect commit succeeds from Connection Mode, post-commit return to connection_browse throws Object.create(null)
		await withControllerHarness(
			{ docA: "{a1|#1e90ff|box}Alpha{/a1} connects Beta and {a1|box}Gamma{/a1}." },
			async ({ controller, leafA }) => {
				assert.equal(controller.setConnectionMode(leafA.markdownView, true), "connection");
				assert.equal(controller.selectConnectionInView(leafA.markdownView, "a1", 0), true);
				controller.handleMoveTargetSelected();
				assert.equal(controller.getDebugSnapshot().status, "reconnecting");
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "anchor_select");

				const betaStart = leafA.getDoc().indexOf("Beta");
				leafA.select(betaStart, betaStart + 4);

				leafA.setDispatchBehavior((spec, runDefault) => {
					if (spec?.effects && !spec?.changes) {
						throw Object.create(null);
					}
					return runDefault(spec);
				});

				const confirmBtn = leafA.hostEl.querySelector(".more-arrows-connect-confirm");
				confirmBtn?.dispatchEvent({ type: "click" });

				const docAfterCommit = leafA.getDoc();
				assert.ok(docAfterCommit.includes("{a1|box}Beta{/a1}"));
				assert.equal(controller.getDebugSnapshot().status, "idle");

				const failedSnap = controller.getDiagnosticsSnapshot();
				assert.equal(failedSnap.interactionState.effectiveOwnership, "anchor_select");
				assert.equal(failedSnap.interactionState.releasePending, true);
				assert.equal(failedSnap.interactionState.pendingReleaseCount, 1);

				// Duplicate click cannot replay reconnect
				confirmBtn?.dispatchEvent({ type: "click" });
				assert.equal(leafA.getDoc(), docAfterCommit);

				// Unblock dispatch and recover back to Connection Mode (connection_browse)
				leafA.setDispatchBehavior(null);
				controller.handleWorkspaceChange("layout-change");
				const recoveredSnap = controller.getDiagnosticsSnapshot();
				assert.equal(recoveredSnap.interactionState.effectiveOwnership, "connection_browse");
				assert.equal(recoveredSnap.interactionState.interactionMode, "connection");
				assert.equal(recoveredSnap.interactionState.releasePending, false);
				assert.equal(recoveredSnap.interactionState.pendingReleaseCount, 0);
			}
		);

		// 3. Same-note two-leaf isolation when leafA post-commit release fails
		await withControllerHarness(
			{
				docA: "Alpha connects Beta and Gamma.",
				sameDocForB: true
			},
			async ({ controller, leafA, leafB, setActiveLeaf }) => {
				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				leafA.select(15, 19);
				leafA.setDispatchBehavior((spec, runDefault) => {
					if (spec?.effects && !spec?.changes) {
						throw Object.create(null);
					}
					return runDefault(spec);
				});
				controller.handleConnectCommand(leafA.editor);
				assert.equal(controller.getEffectiveOwnership(leafA.markdownView), "anchor_select");
				assert.equal(controller.getEffectiveOwnership(leafB.markdownView), "normal");

				setActiveLeaf(leafB);
				controller.handleWorkspaceChange("active-leaf-change");
				assert.equal(controller.getEffectiveOwnership(leafB.markdownView), "normal");
			}
		);
	});
});

function collectStubButtons(rootEl, results = []) {
	if (!rootEl || typeof rootEl !== "object") return results;
	if (rootEl.tagName === "BUTTON") results.push(rootEl);
	for (const child of rootEl.children || []) {
		collectStubButtons(child, results);
	}
	return results;
}

function findStubButton(rootEl, exactText) {
	return collectStubButtons(rootEl).find((b) => b.textContent === exactText);
}

describe("Phase 2 P3 Mutation Safety Gate — M01-M21 & Binding A Stale Cancellation", () => {
	test("T01-T03 (M01-M03): QuickInsertArrowModal Start, Box Wrap, End, rejection, stale edit+undo cancel, selection/IME cancel, and 1-step Undo", async () => {
		await withControllerHarness(
			{ docA: "Alpha target and `code` and $x_{fake}$ tail" },
			async ({ controller, leafA, getSettings }) => {
				const pluginStub = { settings: getSettings(), connectionController: controller, lastInsertedArrow: null };
				const notices = globalThis.__maTestNotices;

				// 1. M01/M02: Wrap Box ("Alpha") commits cleanly in 1 isolated Undo step
				leafA.select(0, 5);
				const wrapModal = new QuickInsertArrowModal({}, leafA.editor, pluginStub, "box");
				wrapModal.open();
				const insertBtn = findStubButton(wrapModal.contentEl, "Insert");
				assert.ok(insertBtn, "QuickInsert modal should render Insert button");
				insertBtn.click();
				assert.equal(leafA.getDoc(), "{a1|#1e90ff|straight,box}Alpha{/a1} target and `code` and $x_{fake}$ tail");
				assert.equal(pluginStub.lastInsertedArrow?.id, "a1");
				assert.equal(pluginStub.lastInsertedArrow?.isBox, true);
				assert.equal(leafA.undoOnce(), true);
				assert.equal(leafA.getDoc(), "Alpha target and `code` and $x_{fake}$ tail");
				assert.equal(leafA.redoOnce(), true);
				assert.equal(leafA.getDoc(), "{a1|#1e90ff|straight,box}Alpha{/a1} target and `code` and $x_{fake}$ tail");

				// 2. Reject excluded code span
				const codeStart = leafA.getDoc().indexOf("`code`") + 1;
				leafA.select(codeStart, codeStart + 4);
				const docBeforeExcluded = leafA.getDoc();
				const excludedModal = new QuickInsertArrowModal({}, leafA.editor, pluginStub, "auto");
				excludedModal.open();
				findStubButton(excludedModal.contentEl, "Insert").click();
				assert.equal(leafA.getDoc(), docBeforeExcluded);

				// 3. Binding A: edit + undo (identical string, new docRef!) while modal open -> cancel cleanly with 0 dispatches!
				const targetPos = leafA.getDoc().indexOf("target");
				leafA.select(targetPos, targetPos);
				const revModal = new QuickInsertArrowModal({}, leafA.editor, pluginStub, "auto");
				revModal.open();
				const refBeforeRevEdit = leafA.getCmState().doc;
				leafA.edit([{ from: docBeforeExcluded.length, to: docBeforeExcluded.length, insert: " X" }]);
				assert.equal(leafA.undoOnce(), true);
				assert.equal(leafA.getDoc(), docBeforeExcluded);
				assert.notEqual(leafA.getCmState().doc, refBeforeRevEdit);
				let dispatches = 0;
				leafA.setDispatchBehavior((spec, runDefault) => {
					dispatches += 1;
					return runDefault(spec);
				});
				notices.length = 0;
				findStubButton(revModal.contentEl, "Insert").click();
				leafA.setDispatchBehavior(null);
				assert.equal(dispatches, 0);
				assert.equal(leafA.getDoc(), docBeforeExcluded);
				assert.equal(revModal.closed, true);
				assert.ok(notices.some((m) => m.includes("cancelled")));

				// 4. Selection change between modal open and submit -> cancel cleanly
				leafA.select(targetPos, targetPos + 6);
				const selModal = new QuickInsertArrowModal({}, leafA.editor, pluginStub, "box");
				selModal.open();
				leafA.select(targetPos + 1, targetPos + 3);
				findStubButton(selModal.contentEl, "Insert").click();
				assert.equal(leafA.getDoc(), docBeforeExcluded);
				assert.equal(selModal.closed, true);

				// 5. IME composing blocks mutation cleanly
				leafA.select(targetPos, targetPos);
				const imeModal = new QuickInsertArrowModal({}, leafA.editor, pluginStub, "auto");
				imeModal.open();
				leafA.viewProxy.composing = true;
				findStubButton(imeModal.contentEl, "Insert").click();
				leafA.viewProxy.composing = false;
				assert.equal(leafA.getDoc(), docBeforeExcluded);

				// 6. Pure planner rejects truncated/incomplete snapshot + duplicate ID
				const truncated = buildQuickInsertArrowChanges(docBeforeExcluded, {
					role: "start",
					selectionFrom: targetPos,
					selectionTo: targetPos,
					arrowId: "a2",
					precomputedSnapshot: {
						...analyzeDocumentSnapshot(docBeforeExcluded),
						inventoryComplete: false
					}
				});
				assert.equal(truncated.ok, false);
				const dupIdRes = buildQuickInsertArrowChanges(docBeforeExcluded, {
					role: "start",
					selectionFrom: targetPos,
					selectionTo: targetPos,
					arrowId: "a1"
				});
				assert.equal(dupIdRes.ok, false);

				// 7. M03: End insertion for existing a1 completes pair cleanly in 1 step
				const endBuilt = buildQuickInsertArrowChanges(docBeforeExcluded, {
					role: "end",
					selectionFrom: targetPos,
					selectionTo: targetPos + 6,
					arrowId: "a1",
					isBox: true
				});
				assert.equal(endBuilt.ok, true);
				const endOutcome = applyAtomicTextChangesWithOutcome(leafA.editor, endBuilt.changes);
				assert.equal(endOutcome.status, "COMMITTED");
				assert.ok(leafA.getDoc().includes("{a1|box}target{/a1}"));
			}
		);
	});

	test("T04 (M04): insertMatchingArrowEnd matches preferred/actual box flag, sets empty-box caret, rejects excluded, and cancels on stale edit+undo", async () => {
		await withControllerHarness(
			{ docA: "{b1|#ef4444|box}Source{/b1} and Dest here and `code`." },
			async ({ controller, leafA, getSettings }) => {
				const pluginStub = {
					settings: getSettings(),
					connectionController: controller,
					// Deliberately wrong cached isBox to verify plan derives true box status from snapshot (M-F03 fix)
					lastInsertedArrow: { id: "b1", isBox: false }
				};

				// 1. Selection wrap emits {b1|box}...{/b1}
				const destFrom = leafA.getDoc().indexOf("Dest");
				leafA.select(destFrom, destFrom + 4);
				const rev1 = captureAuthoritativeEditorRevision(leafA.editor);
				assert.equal(insertMatchingArrowEnd(leafA.editor, pluginStub, rev1), true);
				assert.equal(leafA.getDoc(), "{b1|#ef4444|box}Source{/b1} and {b1|box}Dest{/b1} here and `code`.");
				assert.equal(pluginStub.lastInsertedArrow.isBox, true);
				assert.equal(leafA.undoOnce(), true);

				// 2. Empty-cursor insertion places caret inside {b1|box}|{/b1}
				leafA.select(destFrom, destFrom);
				const rev2 = captureAuthoritativeEditorRevision(leafA.editor);
				assert.equal(insertMatchingArrowEnd(leafA.editor, pluginStub, rev2), true);
				const expectedEmptyCaretDoc = "{b1|#ef4444|box}Source{/b1} and {b1|box}{/b1}Dest here and `code`.";
				assert.equal(leafA.getDoc(), expectedEmptyCaretDoc);
				const selAfter = leafA.getCmState().selection.main;
				assert.equal(selAfter.from, expectedEmptyCaretDoc.lastIndexOf("{/b1}"));
				assert.equal(leafA.undoOnce(), true);

				// 3. Stale edit+undo before execution cancels with 0 dispatches
				const beforeStale = leafA.getDoc();
				const staleRev = captureAuthoritativeEditorRevision(leafA.editor);
				leafA.edit([{ from: beforeStale.length, to: beforeStale.length, insert: "!" }]);
				assert.equal(leafA.undoOnce(), true);
				assert.equal(leafA.getDoc(), beforeStale);
				let dispatches = 0;
				leafA.setDispatchBehavior((s, run) => { dispatches += 1; return run(s); });
				assert.equal(insertMatchingArrowEnd(leafA.editor, pluginStub, staleRev), false);
				leafA.setDispatchBehavior(null);
				assert.equal(dispatches, 0);
				assert.equal(leafA.getDoc(), beforeStale);

				// 4. Excluded code position fails closed
				const codeInner = leafA.getDoc().indexOf("`code`") + 2;
				leafA.select(codeInner, codeInner);
				const exclRev = captureAuthoritativeEditorRevision(leafA.editor);
				assert.equal(insertMatchingArrowEnd(leafA.editor, pluginStub, exclRev), false);
			}
		);
	});

	test("T05-T07 (M05-M07): Edit modal, ArrowPickerModal, executeEditArrow, and executeDeleteArrow enforce revision lock and post-validation", async () => {
		await withControllerHarness(
			{ docA: "{a1|#1e90ff|box}Source{/a1} to {a1|box}Target{/a1}." },
			async ({ controller, leafA, getSettings }) => {
				const pluginStub = { settings: getSettings(), connectionController: controller, lastInsertedArrow: null };
				const notices = globalThis.__maTestNotices;

				// 1. M06: ArrowPickerModal stale edit+undo cancels cleanly before invoking callback
				let pickerCalls = 0;
				const picker = new ArrowPickerModal({}, leafA.editor, pluginStub, "delete", () => { pickerCalls += 1; });
				picker.open();
				const orig = leafA.getDoc();
				leafA.edit([{ from: orig.length, to: orig.length, insert: "z" }]);
				assert.equal(leafA.undoOnce(), true);
				assert.equal(leafA.getDoc(), orig);
				notices.length = 0;
				findStubButton(picker.contentEl, "Delete").click();
				assert.equal(pickerCalls, 0);
				assert.equal(picker.closed, true);
				assert.ok(notices.some((m) => m.includes("cancelled")));

				// 2. M05: QuickInsertArrowModal edit mode stale cancel + executeEditArrow stale/invalid ID rejection
				const editModal = new QuickInsertArrowModal({}, leafA.editor, pluginStub, "edit", "a1");
				editModal.open();
				leafA.edit([{ from: orig.length, to: orig.length, insert: "z" }]);
				assert.equal(leafA.undoOnce(), true);
				findStubButton(editModal.contentEl, "Save Changes").click();
				assert.equal(leafA.getDoc(), orig);
				assert.equal(editModal.closed, true);

				const editRev = captureAuthoritativeEditorRevision(leafA.editor);
				leafA.edit([{ from: orig.length, to: orig.length, insert: "z" }]);
				assert.equal(leafA.undoOnce(), true);
				assert.equal(
					executeEditArrow(leafA.editor, "a1", { identifier: "a2", color: "#22c55e", type: "straight", isBox: true }, "a2", undefined, editRev),
					"stale"
				);
				assert.equal(
					executeEditArrow(leafA.editor, "a1", { identifier: "bad|id", color: "#22c55e", type: "straight", isBox: true }, "bad|id"),
					"no-changes"
				);

				// Fresh Edit commits atomically and undoes in 1 step
				const freshEditRev = captureAuthoritativeEditorRevision(leafA.editor);
				assert.equal(
					executeEditArrow(leafA.editor, "a1", { identifier: "a2", color: "#22c55e", type: "straight", isBox: true }, "a2", undefined, freshEditRev),
					"applied"
				);
				assert.ok(leafA.getDoc().includes("{a2|#22c55e|straight,box}Source{/a2}"));
				assert.equal(leafA.undoOnce(), true);
				assert.equal(leafA.getDoc(), orig);

				// 3. M07: executeDeleteArrow stale edit+undo cancels with 0 dispatches; incomplete snapshot fails closed; fresh deletes cleanly
				const delRev = captureAuthoritativeEditorRevision(leafA.editor);
				leafA.edit([{ from: orig.length, to: orig.length, insert: "z" }]);
				assert.equal(leafA.undoOnce(), true);
				assert.equal(executeDeleteArrow(leafA.editor, "a1", delRev), false);
				const incSnap = { ...analyzeDocumentSnapshot(orig), inventoryComplete: false };
				assert.equal(executeDeleteArrow(leafA.editor, "a1", captureAuthoritativeEditorRevision(leafA.editor), incSnap), false);
				assert.equal(executeDeleteArrow(leafA.editor, "a1", captureAuthoritativeEditorRevision(leafA.editor)), true);
				assert.equal(leafA.getDoc(), "Source to Target.");
				assert.equal(leafA.undoOnce(), true);
				assert.equal(leafA.getDoc(), orig);
			}
		);
	});

	test("T08-T10 (M08-M10): Connect Start non-mutating & Connect/Reconnect async-wait/edit+undo/IME stale cancellation", async () => {
		// M08 + M09 async wait edit+undo cancels cleanly without rebasing/retrying
		await withControllerHarness(
			{ docA: "Alpha connects Beta end." },
			async ({ controller, leafA, setVaultFile, setVaultReadHandler, flushMicrotasks }) => {
				setVaultFile("NoteA.md", leafA.getDoc());
				let resolveRead = null;
				setVaultReadHandler(() => new Promise((r) => { resolveRead = r; }));

				const startRef = leafA.getCmState().doc;
				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				assert.equal(controller.getDebugSnapshot().status, "source_selected");
				// M08: Start must not mutate document
				assert.equal(leafA.getCmState().doc, startRef);

				const bPos = leafA.getDoc().indexOf("Beta");
				leafA.select(bPos, bPos + 4);
				controller.handleExternalFileModify("NoteA.md");
				controller.handleConnectCommand(leafA.editor);
				assert.equal(typeof resolveRead, "function");

				// While async read is in flight, mutate and undo back to identical text!
				const base = leafA.getDoc();
				leafA.edit([{ from: base.length, to: base.length, insert: " " }]);
				assert.equal(leafA.undoOnce(), true);
				assert.equal(leafA.getDoc(), base);
				assert.notEqual(leafA.getCmState().doc, startRef);

				resolveRead(base);
				for (let i = 0; i < 4; i++) await flushMicrotasks();
				// Binding A: MUST cancel cleanly with 0 tag insertion despite matching string text
				assert.equal(leafA.getDoc(), base);
				assert.equal(controller.getDebugSnapshot().status, "idle");
			}
		);

		// M09 & M10: Reconnect IME composing + async waitingCommit edit+undo stale cancellation
		await withControllerHarness(
			{ docA: "{a1|#1e90ff|box}Source{/a1} -> {a1|box}First{/a1} -> Second" },
			async ({ controller, leafA, setVaultFile, setVaultReadHandler, flushMicrotasks }) => {
				controller.setConnectionMode(leafA.markdownView, true);
				assert.equal(controller.selectConnectionInView(leafA.markdownView, "a1", 0), true);
				controller.handleMoveTargetSelected();
				assert.equal(controller.getDebugSnapshot().status, "reconnecting");
				const sPos = leafA.getDoc().indexOf("Second");
				leafA.select(sPos, sPos + 6);
				const beforeIme = leafA.getDoc();
				leafA.viewProxy.composing = true;
				controller.handleConnectCommand(leafA.editor);
				assert.equal(leafA.getDoc(), beforeIme);
				leafA.viewProxy.composing = false;

				// M10 async waitingCommit edit+undo cancels cleanly with 0 dispatches
				setVaultFile("NoteA.md", beforeIme);
				let resolveReconnRead = null;
				setVaultReadHandler(() => new Promise((r) => { resolveReconnRead = r; }));
				controller.handleExternalFileModify("NoteA.md");
				controller.handleConnectCommand(leafA.editor);
				assert.equal(typeof resolveReconnRead, "function");
				leafA.edit([{ from: beforeIme.length, to: beforeIme.length, insert: " " }]);
				assert.equal(leafA.undoOnce(), true);
				assert.equal(leafA.getDoc(), beforeIme);
				resolveReconnRead(beforeIme);
				for (let i = 0; i < 4; i++) await flushMicrotasks();
				assert.equal(leafA.getDoc(), beforeIme);
				assert.equal(controller.getDebugSnapshot().status, "idle");
			}
		);
	});

	test("T11-T16 (M11-M16): Controller Delete (N=1 & Menu), ConnectionManagerModal (M12-M16), and Binding A stale edit+undo", async () => {
		const docMulti = "{g1|#1e90ff|box}Main{/g1} -> {g1|box}B1{/g1} -> {g1|box}B2{/g1} and {s1|#22c55e|box}Single{/s1}->{s1|box}End1{/s1} and {eb1|#f59e0b|box}{/eb1} and {oe1} and {dup|#ef4444}A {dup|#ef4444}B {dup}";
		await withControllerHarness(
			{ docA: docMulti },
			async ({ controller, leafA, getSettings }) => {
				const pluginStub = { settings: getSettings(), connectionController: controller, lastInsertedArrow: null };
				const menus = globalThis.__maTestMenus;
				const notices = globalThis.__maTestNotices;

				// 1. M11: ConnectionController.handleDeleteSelected N>1 menu stale edit+undo cancels cleanly with 0 dispatches
				controller.setConnectionMode(leafA.markdownView, true);
				assert.equal(controller.selectConnectionInView(leafA.markdownView, "g1", null), true);
				menus.length = 0;
				controller.handleDeleteSelected();
				assert.equal(menus.length, 1);
				const menuTextBefore = leafA.getDoc();
				leafA.edit([{ from: 0, to: 0, insert: "Prefix " }]);
				assert.equal(leafA.undoOnce(), true);
				assert.equal(leafA.getDoc(), menuTextBefore);
				let dispatches = 0;
				leafA.setDispatchBehavior((s, run) => { dispatches += 1; return run(s); });
				notices.length = 0;
				menus[0].items[0].trigger();
				leafA.setDispatchBehavior(null);
				assert.equal(dispatches, 0);
				assert.equal(leafA.getDoc(), menuTextBefore);
				assert.ok(notices.some((m) => m.includes("cancelled")));

				// M11 N=1 fresh delete succeeds & undoes in 1 step
				assert.equal(controller.selectConnectionInView(leafA.markdownView, "s1", null), true);
				controller.handleDeleteSelected();
				assert.equal(leafA.getDoc().includes("{s1|"), false);
				assert.equal(leafA.undoOnce(), true);
				assert.equal(leafA.getDoc(), menuTextBefore);

				// 2. M12, M13, M14, M15, M16: ConnectionManagerModal stale edit+undo blocks every action without retry
				const mgrStale = new ConnectionManagerModal({}, leafA.markdownView, pluginStub, "connections");
				mgrStale.open();
				const buttonsConn = collectStubButtons(mgrStale.connListEl);
				const deleteButtons = buttonsConn.filter((b) => b.textContent === "Delete" || b.textContent === "Delete…");
				assert.ok(deleteButtons.length >= 2);
				const delSingleBtn = deleteButtons[1];
				const diagButtons = collectStubButtons(mgrStale.diagListEl);
				const emptyBoxDelBtn = diagButtons.find((b) => b.textContent === "Delete Group");
				const removeOrphanBtn = diagButtons.find((b) => b.textContent === "Remove Orphan Tag");
				const splitDupBtn = diagButtons.find((b) => b.textContent.startsWith("Split S1"));
				assert.ok(emptyBoxDelBtn && removeOrphanBtn && splitDupBtn);

				// Apply edit+undo so docRef changes despite identical string
				leafA.edit([{ from: menuTextBefore.length, to: menuTextBefore.length, insert: " end" }]);
				assert.equal(leafA.undoOnce(), true);
				assert.equal(leafA.getDoc(), menuTextBefore);

				// M12 single Delete stale
				dispatches = 0;
				leafA.setDispatchBehavior((s, run) => { dispatches += 1; return run(s); });
				delSingleBtn.click();
				assert.equal(dispatches, 0);
				assert.equal(mgrStale.closed, true);

				// M15 empty-box Delete Group stale
				mgrStale.closed = false;
				emptyBoxDelBtn.click();
				assert.equal(dispatches, 0);
				assert.equal(mgrStale.closed, true);

				// M16 immediate diagnostic repair (Remove Orphan Tag) stale
				mgrStale.closed = false;
				removeOrphanBtn.click();
				assert.equal(dispatches, 0);
				assert.equal(mgrStale.closed, true);
				leafA.setDispatchBehavior(null);

				// 3. M16 two-step pendingRepair confirmation also rejects stale edit+undo before Confirm click
				const mgrConfirm = new ConnectionManagerModal({}, leafA.markdownView, pluginStub, "diagnostics");
				mgrConfirm.open();
				const splitBtnFresh = collectStubButtons(mgrConfirm.diagListEl).find((b) => b.textContent.startsWith("Split S1"));
				assert.ok(splitBtnFresh);
				splitBtnFresh.click();
				const confirmBtn = findStubButton(mgrConfirm.confirmBannerEl, "Confirm Repair");
				assert.ok(confirmBtn, "pendingRepair banner should appear for destructive Split S1 repair");
				const beforeConfirmEdit = leafA.getDoc();
				leafA.edit([{ from: beforeConfirmEdit.length, to: beforeConfirmEdit.length, insert: " x" }]);
				assert.equal(leafA.undoOnce(), true);
				dispatches = 0;
				leafA.setDispatchBehavior((s, run) => { dispatches += 1; return run(s); });
				confirmBtn.click();
				leafA.setDispatchBehavior(null);
				assert.equal(dispatches, 0);
				assert.equal(leafA.getDoc(), beforeConfirmEdit);
				assert.equal(mgrConfirm.closed, true);

				// 4. Fresh ConnectionManagerModal succeeds on M12 (single Delete), M13 (branch delete), M14 (entire group delete), and M15 (empty-box Delete Group)
				const mgrFresh = new ConnectionManagerModal({}, leafA.markdownView, pluginStub, "connections");
				mgrFresh.open();
				// M12 fresh single Delete ("Delete" on s1)
				findStubButton(mgrFresh.connListEl, "Delete").click();
				assert.equal(leafA.getDoc().includes("{s1|"), false);
				assert.equal(leafA.undoOnce(), true);
				assert.equal(leafA.getDoc(), beforeConfirmEdit);

				// M13 fresh branch Delete Target 1 on g1
				menus.length = 0;
				mgrFresh.open();
				findStubButton(mgrFresh.connListEl, "Delete…").click();
				assert.equal(menus.length, 1);
				menus[0].items.find((i) => !i.isSeparator && i.title.startsWith("Delete Target 1")).trigger();
				assert.equal(leafA.getDoc().includes("{g1|box}B1{/g1}"), false);
				assert.equal(leafA.getDoc().includes("{g1|box}B2{/g1}"), true);
				assert.equal(leafA.undoOnce(), true);
				assert.equal(leafA.getDoc(), beforeConfirmEdit);

				// M14 fresh Delete Entire Group on g1
				menus.length = 0;
				mgrFresh.open();
				findStubButton(mgrFresh.connListEl, "Delete…").click();
				menus[0].items.find((i) => !i.isSeparator && i.title.startsWith("Delete Entire Group")).trigger();
				assert.equal(leafA.getDoc().includes("{g1|"), false);
				assert.equal(leafA.undoOnce(), true);
				assert.equal(leafA.getDoc(), beforeConfirmEdit);

				// M15 fresh empty-box Delete Group on eb1
				mgrFresh.open();
				findStubButton(mgrFresh.diagListEl, "Delete Group").click();
				assert.equal(leafA.getDoc().includes("eb1"), false);
				assert.equal(leafA.undoOnce(), true);
				assert.equal(leafA.getDoc(), beforeConfirmEdit);
			}
		);
	});

	test("T17-T21 (M17-M21): AmbiguousDollarQuickFixModal stale lock, M18 static replaceSelection ban & negative controls, M19 native editing/undo, M20 non-docChanged jump, M21 RV/settings isolation", async () => {
		// M17: AmbiguousDollarQuickFixModal stale edit+undo closes safely without loop/retry
		await withControllerHarness(
			{ docA: "Price $a, {lost} and code `total is 5$`" },
			async ({ controller, leafA, getSettings }) => {
				const pluginStub = { settings: getSettings(), connectionController: controller, lastInsertedArrow: null };
				const modal = new AmbiguousDollarQuickFixModal({}, leafA.editor, pluginStub);
				modal.open();
				const fixBtn = findStubButton(modal.contentEl, "Escape literal '$' (\\$)");
				assert.ok(fixBtn);
				const doc0 = leafA.getDoc();
				leafA.edit([{ from: doc0.length, to: doc0.length, insert: " " }]);
				assert.equal(leafA.undoOnce(), true);
				let dispatches = 0;
				leafA.setDispatchBehavior((s, run) => { dispatches += 1; return run(s); });
				fixBtn.click();
				leafA.setDispatchBehavior(null);
				assert.equal(dispatches, 0);
				assert.equal(modal.closed, true);
				assert.equal(leafA.getDoc(), doc0);

				// Fresh Quick Fix succeeds & restores in 1 Undo step
				const modalFresh = new AmbiguousDollarQuickFixModal({}, leafA.editor, pluginStub);
				modalFresh.open();
				findStubButton(modalFresh.contentEl, "Escape literal '$' (\\$)").click();
				assert.equal(leafA.getDoc(), "Price \\$a, {lost} and code `total is 5$`");
				assert.equal(modalFresh.closed, true);
				assert.equal(leafA.undoOnce(), true);
				assert.equal(leafA.getDoc(), doc0);
			}
		);

		// M18: Static zero-replaceSelection invariant + Negative Controls for stale-rebase & bypass
		for (const relPath of [
			"src/quickInsertModal.ts",
			"src/connectionController.ts",
			"src/main.ts",
			"src/arrowsViewPlugin.ts",
			"src/readingViewArrows.ts"
		]) {
			const src = readFileSync(resolve(process.cwd(), relPath), "utf8");
			assert.equal(/\breplaceSelection\s*\(/.test(src), false, `Forbidden direct editor.replaceSelection found in ${relPath}`);
		}
		// Negative control: verify applyAtomicTextChangesWithOutcome catches docRef mismatch even if string matches
		const h = createCmEditorHarness("Text {a1|#1e90ff}A {a1}B");
		const staleDocRef = h.cmView.state.doc;
		h.applyDocEdit([{ from: 0, to: 0, insert: "X" }]);
		h.applyDocEdit([{ from: 0, to: 1, insert: "" }]);
		assert.notEqual(h.cmView.state.doc, staleDocRef);
		const ncOutcome = applyAtomicTextChangesWithOutcome(
			h.editor,
			[{ from: 5, to: 5, insert: "Y" }],
			{ expectedDocRef: staleDocRef, expectedDocText: h.getDoc() }
		);
		assert.equal(ncOutcome.status, "NOT_COMMITTED");
		assert.equal(ncOutcome.reason, "stale-revision");

		// M19, M20, M21: Native typing & external modify; non-content jump dispatch leaves docRef untouched; saveSettings never edits notes
		await withControllerHarness(
			{ docA: "Plain {a1|#1e90ff}Src{/a1} to {a1}End{/a1}." },
			async ({ controller, leafA, getSettings, setVaultFile, flushMicrotasks }) => {
				// M19: native typing works freely in normal mode, and external modify cancels active connect safely
				leafA.edit([{ from: 0, to: 0, insert: "Note: " }]);
				assert.equal(leafA.getDoc().startsWith("Note: "), true);
				assert.equal(leafA.undoOnce(), true);
				leafA.select(0, 5);
				controller.handleConnectCommand(leafA.editor);
				assert.equal(controller.getDebugSnapshot().status, "source_selected");
				setVaultFile("NoteA.md", "Changed externally");
				controller.handleExternalFileModify("NoteA.md");
				for (let i = 0; i < 4; i++) await flushMicrotasks();
				assert.equal(controller.getDebugSnapshot().status, "idle");
				assert.equal(leafA.getDoc(), "Plain {a1|#1e90ff}Src{/a1} to {a1}End{/a1}.");

				// M20: non-content jump dispatch does not alter document
				const docBeforeJump = leafA.getDoc();
				const pluginStub = { settings: getSettings(), connectionController: controller, lastInsertedArrow: null };
				const mgr = new ConnectionManagerModal({}, leafA.markdownView, pluginStub, "connections");
				mgr.open();
				const jumpBtn = findStubButton(mgr.connListEl, "Jump");
				assert.ok(jumpBtn);
				let sawScrollOnly = false;
				const origRef = leafA.getCmState().doc;
				leafA.setDispatchBehavior((spec, run) => {
					if (!spec?.changes && spec?.selection) sawScrollOnly = true;
					return run(spec);
				});
				jumpBtn.click();
				leafA.setDispatchBehavior(null);
				assert.equal(sawScrollOnly, true);
				assert.equal(leafA.getCmState().doc, origRef);
				assert.equal(leafA.getDoc(), docBeforeJump);

				// M21: Plugin saveSettings persists settings without touching note text
				const plugin = Object.create(ArrowsPlugin.prototype);
				let savedDataCount = 0;
				plugin.settings = normalizeLoadedSettings(DEFAULT_SETTINGS);
				plugin.saveData = async () => { savedDataCount += 1; };
				plugin.readingViewManager = { setExternalSelection() {}, invalidateCaches() {}, scheduleRefreshAll() {}, refreshAll() {} };
				plugin.connectionController = controller;
				plugin.manifest = { id: "more-arrows" };
				plugin.app = { workspace: { iterateAllLeaves() {} } };
				await plugin.saveSettings();
				assert.equal(savedDataCount, 1);
				assert.equal(leafA.getDoc(), docBeforeJump);
			}
		);
	});
});

describe("TC-03 Priority 1 & Priority 2 Mutation Coverage Matrix (M01-M06, M09, M11, M13, M14, M16) & W24/W25/W27/W28", () => {
	test("TC03-M11-CTRL-DEL-GROUP: Controller Delete Entire Group handles fresh delete + 1-step Undo and rejects stale revision & same-ID replacement", async () => {
		const origDoc = "{g1|#1e90ff|box}Src{/g1} -> {g1|box}B1{/g1} -> {g1|box}B2{/g1} keep.";
		await withControllerHarness(
			{ docA: origDoc },
			async ({ controller, leafA }) => {
				const menus = globalThis.__maTestMenus;
				const notices = globalThis.__maTestNotices;

				// 1. Stale edit+undo on Delete Entire Group item (after separator) -> 0 dispatches
				controller.setConnectionMode(leafA.markdownView, true);
				assert.equal(controller.selectConnectionInView(leafA.markdownView, "g1", null), true);
				menus.length = 0;
				controller.handleDeleteSelected();
				assert.equal(menus.length, 1);
				const delGroupItem1 = menus[0].items.find((i) => !i.isSeparator && i.title.startsWith("Delete Entire Group"));
				assert.ok(delGroupItem1, "Menu must offer Delete Entire Group");

				leafA.edit([{ from: 0, to: 0, insert: "X " }]);
				assert.equal(leafA.undoOnce(), true);
				assert.equal(leafA.getDoc(), origDoc);
				let dispatches = 0;
				leafA.setDispatchBehavior((s, run) => { dispatches += 1; return run(s); });
				notices.length = 0;
				delGroupItem1.trigger();
				leafA.setDispatchBehavior(null);
				assert.equal(dispatches, 0);
				assert.equal(leafA.getDoc(), origDoc);
				assert.ok(notices.some((m) => m.includes("cancelled")));

				// 2. Same-ID replacement while menu open -> 0 dispatches
				assert.equal(controller.selectConnectionInView(leafA.markdownView, "g1", null), true);
				menus.length = 0;
				controller.handleDeleteSelected();
				const delGroupItem2 = menus[0].items.find((i) => !i.isSeparator && i.title.startsWith("Delete Entire Group"));
				assert.ok(delGroupItem2);
				const altSameIdDoc = "{g1|#ef4444|box}AltSrc{/g1} -> {g1|box}Alt1{/g1} -> {g1|box}Alt2{/g1}.";
				leafA.edit([{ from: 0, to: leafA.getDoc().length, insert: altSameIdDoc }]);
				dispatches = 0;
				leafA.setDispatchBehavior((s, run) => { dispatches += 1; return run(s); });
				delGroupItem2.trigger();
				leafA.setDispatchBehavior(null);
				assert.equal(dispatches, 0);
				assert.equal(leafA.getDoc(), altSameIdDoc);

				// 3. Fresh Delete Entire Group deletes all g1 tags & undoes in 1 step
				assert.equal(controller.selectConnectionInView(leafA.markdownView, "g1", null), true);
				menus.length = 0;
				controller.handleDeleteSelected();
				const delGroupItemFresh = menus[0].items.find((i) => !i.isSeparator && i.title.startsWith("Delete Entire Group"));
				assert.ok(delGroupItemFresh);
				delGroupItemFresh.trigger();
				assert.equal(leafA.getDoc(), "AltSrc -> Alt1 -> Alt2.");
				assert.equal(leafA.undoOnce(), true);
				assert.equal(leafA.getDoc(), altSameIdDoc);
			}
		);
	});

	test("TC03-M13-MGR-DEL-TARGET & TC03-M14-MGR-DEL-GROUP: Submenu stale, swapped-note, same-ID replacement, last-branch & unrelated-group preservation", async () => {
		const docA = "{g1|#1e90ff|box}Main{/g1} -> {g1|box}B1{/g1} -> {g1|box}B2{/g1} and {u1|#22c55e}S {u1}E.";
		await withControllerHarness(
			{ docA },
			async ({ controller, leafA, getSettings }) => {
				const pluginStub = { settings: getSettings(), connectionController: controller, lastInsertedArrow: null };
				const menus = globalThis.__maTestMenus;

				// M13 negative controls: stale edit+undo & swapped-note file path change on Delete Target 1
				const mgr1 = new ConnectionManagerModal({}, leafA.markdownView, pluginStub, "connections");
				mgr1.open();
				menus.length = 0;
				findStubButton(mgr1.connListEl, "Delete…").click();
				assert.equal(menus.length, 1);
				const delT1Stale = menus[0].items.find((i) => !i.isSeparator && i.title.startsWith("Delete Target 1"));
				assert.ok(delT1Stale);
				leafA.edit([{ from: 0, to: 0, insert: "Prefix " }]);
				assert.equal(leafA.undoOnce(), true);
				let dispatches = 0;
				leafA.setDispatchBehavior((s, run) => { dispatches += 1; return run(s); });
				delT1Stale.trigger();
				leafA.setDispatchBehavior(null);
				assert.equal(dispatches, 0);
				assert.equal(leafA.getDoc(), docA);

				// Swapped note check for M13
				const mgrSwap13 = new ConnectionManagerModal({}, leafA.markdownView, pluginStub, "connections");
				mgrSwap13.open();
				menus.length = 0;
				findStubButton(mgrSwap13.connListEl, "Delete…").click();
				const delT1Swap = menus[0].items.find((i) => !i.isSeparator && i.title.startsWith("Delete Target 1"));
				leafA.setFilePath("NoteB.md");
				dispatches = 0;
				leafA.setDispatchBehavior((s, run) => { dispatches += 1; return run(s); });
				delT1Swap.trigger();
				leafA.setDispatchBehavior(null);
				assert.equal(dispatches, 0);
				assert.equal(leafA.getDoc(), docA);
				leafA.setFilePath("NoteA.md");

				// M14 negative controls: cross-note swap & same-ID replacement on Delete Entire Group
				const mgr14 = new ConnectionManagerModal({}, leafA.markdownView, pluginStub, "connections");
				mgr14.open();
				menus.length = 0;
				findStubButton(mgr14.connListEl, "Delete…").click();
				const delGrpSwap = menus[0].items.find((i) => !i.isSeparator && i.title.startsWith("Delete Entire Group"));
				assert.ok(delGrpSwap);
				leafA.setFilePath("NoteB.md");
				dispatches = 0;
				leafA.setDispatchBehavior((s, run) => { dispatches += 1; return run(s); });
				delGrpSwap.trigger();
				leafA.setDispatchBehavior(null);
				assert.equal(dispatches, 0);
				leafA.setFilePath("NoteA.md");

				// Same-ID replacement on M14
				const mgr14Rep = new ConnectionManagerModal({}, leafA.markdownView, pluginStub, "connections");
				mgr14Rep.open();
				menus.length = 0;
				findStubButton(mgr14Rep.connListEl, "Delete…").click();
				const delGrpRep = menus[0].items.find((i) => !i.isSeparator && i.title.startsWith("Delete Entire Group"));
				const altDoc = "{g1|#ef4444|box}NewSrc{/g1} -> {g1|box}N1{/g1} -> {g1|box}N2{/g1} and {u1|#22c55e}S {u1}E.";
				leafA.edit([{ from: 0, to: leafA.getDoc().length, insert: altDoc }]);
				dispatches = 0;
				leafA.setDispatchBehavior((s, run) => { dispatches += 1; return run(s); });
				delGrpRep.trigger();
				leafA.setDispatchBehavior(null);
				assert.equal(dispatches, 0);
				assert.equal(leafA.getDoc(), altDoc);

				// M14 fresh Delete Entire Group preserves unrelated u1 & restores in 1 Undo
				const mgrFresh = new ConnectionManagerModal({}, leafA.markdownView, pluginStub, "connections");
				mgrFresh.open();
				menus.length = 0;
				findStubButton(mgrFresh.connListEl, "Delete…").click();
				menus[0].items.find((i) => !i.isSeparator && i.title.startsWith("Delete Entire Group")).trigger();
				assert.equal(leafA.getDoc(), "NewSrc -> N1 -> N2 and {u1|#22c55e}S {u1}E.");
				assert.equal(leafA.undoOnce(), true);
				assert.equal(leafA.getDoc(), altDoc);
			}
		);
	});

	test("TC03-M16-GUIDED-REPAIR-CTRL: handleDiagnosticsRepairCommit validates stale, unsafe, and valid repairs with 1-step Undo", async () => {
		const doc = "Safe {ok1|#22c55e}A {ok1}B. Orphan {o1} and $a, {amb} and code `5$`";
		await withControllerHarness(
			{ docA: doc },
			async ({ controller, leafA }) => {
				const rev = captureAuthoritativeEditorRevision(leafA.editor);
				const snap = analyzeDocumentSnapshot(doc);
				const oTok = snap.tokens.find((t) => t.raw === "{o1}");
				const repairAction = { kind: "remove-orphan-end", arrowId: "o1", token: { from: oTok.from, to: oTok.to, raw: oTok.raw } };

				// Stale edit+undo rejection
				leafA.edit([{ from: 0, to: 0, insert: " " }]);
				assert.equal(leafA.undoOnce(), true);
				const staleRes = controller.handleDiagnosticsRepairCommit(leafA.editor, repairAction, rev, snap);
				assert.equal(staleRes.ok, false);
				assert.equal(staleRes.stale, true);
				assert.equal(leafA.getDoc(), doc);

				// Unsafe ID rejection
				const ambRes = controller.handleDiagnosticsRepairCommit(
					leafA.editor,
					{ kind: "remove-orphan-end", arrowId: "amb", token: { from: doc.indexOf("{amb}"), to: doc.indexOf("{amb}") + 5, raw: "{amb}" } },
					captureAuthoritativeEditorRevision(leafA.editor)
				);
				assert.equal(ambRes.ok, false);
				assert.equal(leafA.getDoc(), doc);

				// Valid repair commits atomically and undoes in 1 step
				const freshRes = controller.handleDiagnosticsRepairCommit(
					leafA.editor,
					repairAction,
					captureAuthoritativeEditorRevision(leafA.editor)
				);
				assert.equal(freshRes.ok, true);
				assert.equal(leafA.getDoc().includes("{o1}"), false);
				assert.equal(leafA.getDoc().includes("{ok1|#22c55e}"), true);
				assert.equal(leafA.undoOnce(), true);
				assert.equal(leafA.getDoc(), doc);
			}
		);
	});

	test("TC03-M01, TC03-M02, TC03-M03, TC03-M04, TC03-M05, TC03-M06, TC03-M09: Priority 2 mutation matrix obligations", async () => {
		const initialDoc = "Alpha point Beta end.\n\nPara2 {ok1|#22c55e}X {ok1}Y and $x_{mathId}$ and `codeId` and Price $a, {ambId} and code `5$`";
		await withControllerHarness(
			{ docA: initialDoc },
			async ({ controller, leafA, getSettings }) => {
				const pluginStub = { settings: getSettings(), connectionController: controller, lastInsertedArrow: null };
				const collectEls = (root, tag) => root.querySelectorAll(tag);

				// M01: Non-box point start via QuickInsertArrowModal("auto") & explicit excluded-ID collision via modal input
				const pointPos = leafA.getDoc().indexOf("point") + 5;
				leafA.select(pointPos, pointPos);
				const m01Modal = new QuickInsertArrowModal({}, leafA.editor, pluginStub, "auto");
				m01Modal.open();
				const inputs1 = collectEls(m01Modal.contentEl, "input");
				assert.ok(inputs1.length > 0);
				// Try colliding with mathId inside excluded math
				inputs1[0]._onChange("mathId");
				let dispatches = 0;
				leafA.setDispatchBehavior((s, run) => { dispatches += 1; return run(s); });
				findStubButton(m01Modal.contentEl, "Insert").click();
				leafA.setDispatchBehavior(null);
				assert.equal(dispatches, 0);
				assert.equal(leafA.getDoc(), initialDoc);

				// Try valid auto-ID point insert
				const m01Fresh = new QuickInsertArrowModal({}, leafA.editor, pluginStub, "auto");
				m01Fresh.open();
				findStubButton(m01Fresh.contentEl, "Insert").click();
				assert.ok(leafA.getDoc().includes("Alpha point{a1|#1e90ff}"));

				// Verify intervening external edit increments nextAutoId cleanly on reopen
				const m01Next = new QuickInsertArrowModal({}, leafA.editor, pluginStub, "auto");
				assert.equal(m01Next.arrowId, "a2");
				assert.equal(leafA.undoOnce(), true);
				assert.equal(leafA.getDoc(), initialDoc);

				// M02: QuickInsertArrowModal UI role="end" submit (valid s1, uncertain ambId reject, excluded cursor reject)
				const s1Doc = "{s1|#1e90ff}Src and PlainEnd and Price $a, {ambId} and code `5$`";
				leafA.edit([{ from: 0, to: leafA.getDoc().length, insert: s1Doc }]);
				const endPos = s1Doc.indexOf("PlainEnd") + 8;
				leafA.select(endPos, endPos);
				const m02Modal = new QuickInsertArrowModal({}, leafA.editor, pluginStub, "auto");
				m02Modal.open();
				// Switch role dropdown to "end"
				const selects2 = collectEls(m02Modal.contentEl, "select");
				selects2[0]._onChange("end");
				findStubButton(m02Modal.contentEl, "Insert").click();
				assert.ok(leafA.getDoc().includes("PlainEnd{s1}"));
				assert.equal(leafA.undoOnce(), true);

				// M02 negative: uncertain ambId end via UI input -> 0 dispatches
				leafA.select(endPos, endPos);
				const m02Neg = new QuickInsertArrowModal({}, leafA.editor, pluginStub, "auto");
				m02Neg.open();
				collectEls(m02Neg.contentEl, "select")[0]._onChange("end");
				collectEls(m02Neg.contentEl, "input")[0]._onChange("ambId");
				dispatches = 0;
				leafA.setDispatchBehavior((s, run) => { dispatches += 1; return run(s); });
				findStubButton(m02Neg.contentEl, "Insert").click();
				leafA.setDispatchBehavior(null);
				assert.equal(dispatches, 0);
				assert.equal(leafA.getDoc(), s1Doc);

				// M03: Empty cursor-only box via QuickInsertArrowModal("box") & crossing unsafe/cross-block reject
				leafA.edit([{ from: 0, to: leafA.getDoc().length, insert: initialDoc }]);
				leafA.select(0, 0);
				const m03Empty = new QuickInsertArrowModal({}, leafA.editor, pluginStub, "box");
				m03Empty.open();
				findStubButton(m03Empty.contentEl, "Insert").click();
				assert.ok(leafA.getDoc().startsWith("{a1|#1e90ff|straight,box}{/a1}Alpha"));
				assert.equal(leafA.getCmState().selection.main.from, leafA.getDoc().indexOf("{/a1}"));
				assert.equal(leafA.undoOnce(), true);

				// M03 negative: span crossing CE01 unsafe region or blank line -> 0 dispatches
				const ambStart = leafA.getDoc().indexOf("Price");
				leafA.select(ambStart, leafA.getDoc().length);
				const m03Unsafe = new QuickInsertArrowModal({}, leafA.editor, pluginStub, "box");
				m03Unsafe.open();
				dispatches = 0;
				leafA.setDispatchBehavior((s, run) => { dispatches += 1; return run(s); });
				findStubButton(m03Unsafe.contentEl, "Insert").click();
				leafA.setDispatchBehavior(null);
				assert.equal(dispatches, 0);

				leafA.select(0, leafA.getDoc().indexOf("Para2") + 5);
				const m03Cross = new QuickInsertArrowModal({}, leafA.editor, pluginStub, "box");
				m03Cross.open();
				dispatches = 0;
				leafA.setDispatchBehavior((s, run) => { dispatches += 1; return run(s); });
				findStubButton(m03Cross.contentEl, "Insert").click();
				leafA.setDispatchBehavior(null);
				assert.equal(dispatches, 0);

				// M04: insertMatchingArrowEnd rejects uncertain target ID, incomplete inventory, & crossing unsafe span
				const m04Doc = "{v1|#22c55e|box}V{/v1} plain $x$ and Price $a, {ambId} and code `5$`";
				leafA.edit([{ from: 0, to: leafA.getDoc().length, insert: m04Doc }]);
				const pStart = m04Doc.indexOf("plain");
				const pEnd = m04Doc.indexOf("$x$") + 3;
				leafA.select(pStart, pEnd);
				assert.equal(insertMatchingArrowEnd(leafA.editor, pluginStub, captureAuthoritativeEditorRevision(leafA.editor)), false);
				const ambOnlyDoc = "Price $a, {ambId|#1e90ff|box}S{/ambId} and code `5$` tail";
				leafA.edit([{ from: 0, to: leafA.getDoc().length, insert: ambOnlyDoc }]);
				leafA.select(0, 5);
				assert.equal(insertMatchingArrowEnd(leafA.editor, pluginStub, captureAuthoritativeEditorRevision(leafA.editor)), false);
				const incRes = buildInsertMatchingEndChanges("{v1|#22c55e}V plain", {
					selectionFrom: 14,
					selectionTo: 19,
					precomputedSnapshot: { ...analyzeDocumentSnapshot("{v1|#22c55e}V plain"), inventoryComplete: false }
				});
				assert.equal(incRes.ok, false);

				// M05: Edit modal / executeEditArrow — stale same-ID replacement, excluded-ID rename collision, incomplete non-rename edit, valid rename
				const m05Doc = "{a1|#1e90ff|box}Src{/a1}->{a1|box}Dst{/a1} and {ok1|#22c55e}X {ok1}Y and $x_{exId}$";
				leafA.edit([{ from: 0, to: leafA.getDoc().length, insert: m05Doc }]);
				const editM05 = new QuickInsertArrowModal({}, leafA.editor, pluginStub, "edit", "a1");
				editM05.open();
				// Replace doc with new same-ID a1 relationship while modal open
				const altM05 = "{a1|#ef4444|box}NewSrc{/a1}->{a1|box}NewDst{/a1} and $x_{exId}$";
				leafA.edit([{ from: 0, to: leafA.getDoc().length, insert: altM05 }]);
				dispatches = 0;
				leafA.setDispatchBehavior((s, run) => { dispatches += 1; return run(s); });
				findStubButton(editM05.contentEl, "Save Changes").click();
				leafA.setDispatchBehavior(null);
				assert.equal(dispatches, 0);
				assert.equal(leafA.getDoc(), altM05);

				// Excluded-ID rename collision & incomplete non-rename edit
				leafA.edit([{ from: 0, to: leafA.getDoc().length, insert: m05Doc }]);
				assert.equal(
					executeEditArrow(leafA.editor, "a1", { identifier: "exId", color: "#22c55e", type: "straight", isBox: true }, "exId"),
					"no-changes"
				);
				assert.equal(
					executeEditArrow(
						leafA.editor,
						"a1",
						{ identifier: "a1", color: "#ef4444", type: "straight", isBox: true },
						"a1",
						undefined,
						captureAuthoritativeEditorRevision(leafA.editor),
						{ ...analyzeDocumentSnapshot(m05Doc), inventoryComplete: false }
					),
					"no-changes"
				);
				assert.equal(
					executeEditArrow(leafA.editor, "a1", { identifier: "b2", color: "#22c55e", type: "straight", isBox: true }, "b2"),
					"applied"
				);
				assert.ok(leafA.getDoc().includes("{b2|#22c55e|straight,box}Src{/b2}"));
				assert.ok(leafA.getDoc().includes("{ok1|#22c55e}X {ok1}Y"));
				assert.equal(leafA.undoOnce(), true);

				// M06: ArrowPickerModal stale same-ID replacement & surviving multi-group offset check
				const pickerM06 = new ArrowPickerModal({}, leafA.editor, pluginStub, "delete", () => {
					throw new Error("Should not invoke on stale same-ID replacement");
				});
				pickerM06.open();
				const altM06 = "{a1|#ef4444}OtherStart {a1}OtherEnd and {ok1|#22c55e}X {ok1}Y";
				leafA.edit([{ from: 0, to: leafA.getDoc().length, insert: altM06 }]);
				findStubButton(pickerM06.contentEl, "Delete").click();
				assert.equal(leafA.getDoc(), altM06);
				assert.equal(executeDeleteArrow(leafA.editor, "a1"), true);
				assert.equal(leafA.getDoc(), "OtherStart OtherEnd and {ok1|#22c55e}X {ok1}Y");
			}
		);

		// M09: Controller handleDeleteSelected (N=1) rejects stale same-ID replacement & uncertain ID, and deletes fresh 1:1 atomically
		const m09Doc = "{s1|#22c55e|box}Src{/s1}->{s1|box}End{/s1} and {s2|#1e90ff}A {s2}B.";
		await withControllerHarness({ docA: m09Doc }, async ({ controller: ctrl9, leafA: l9 }) => {
			ctrl9.setConnectionMode(l9.markdownView, true);
			assert.equal(ctrl9.selectConnectionInView(l9.markdownView, "s1", null), true);
			// (a) Replace s1 with a different s1 relationship while selected -> must clear selection and write 0 times
			const m09Replaced = "Prefix {s1|#ef4444|box}NewSrc{/s1}->{s1|box}NewEnd{/s1} and {s2|#1e90ff}A {s2}B.";
			l9.edit([{ from: 0, to: l9.getDoc().length, insert: m09Replaced }]);
			let dispatches9 = 0;
			l9.setDispatchBehavior((s, run) => { dispatches9 += 1; return run(s); });
			ctrl9.handleDeleteSelected();
			l9.setDispatchBehavior(null);
			assert.equal(dispatches9, 0);
			assert.equal(l9.getDoc(), m09Replaced);
			assert.equal(ctrl9.getDebugSnapshot().status, "idle");

			// (b) Uncertain ID (CE01 making s1 uncertain): cannot select uncertain ID, and if selected beforehand, making it uncertain blocks delete (0 dispatches)
			const m09Uncertain = `${m09Doc}\nPrice $a, {s1} and code \`5$\``;
			l9.edit([{ from: 0, to: l9.getDoc().length, insert: m09Uncertain }]);
			assert.equal(ctrl9.selectConnectionInView(l9.markdownView, "s1", null), false);
			l9.edit([{ from: 0, to: l9.getDoc().length, insert: m09Doc }]);
			assert.equal(ctrl9.selectConnectionInView(l9.markdownView, "s1", null), true);
			l9.edit([{ from: 0, to: l9.getDoc().length, insert: m09Uncertain }]);
			dispatches9 = 0;
			l9.setDispatchBehavior((s, run) => { dispatches9 += 1; return run(s); });
			ctrl9.handleDeleteSelected();
			l9.setDispatchBehavior(null);
			assert.equal(dispatches9, 0);
			assert.equal(l9.getDoc(), m09Uncertain);
		});
		// (c) Fresh 1:1 delete succeeds, preserves s2, and undoes in 1 isolated CM6 step
		await withControllerHarness({ docA: m09Doc }, async ({ controller: ctrl9c, leafA: l9c }) => {
			ctrl9c.setConnectionMode(l9c.markdownView, true);
			assert.equal(ctrl9c.selectConnectionInView(l9c.markdownView, "s1", null), true);
			ctrl9c.handleDeleteSelected();
			assert.equal(l9c.getDoc(), "Src->End and {s2|#1e90ff}A {s2}B.");
			assert.equal(l9c.undoOnce(), true);
			assert.equal(l9c.getDoc(), m09Doc);
		});
	});

	test("TC03-W24-MANAGER-SNAPSHOT, TC03-W25-CTRL-DIAGNOSTICS, TC03-W27-QUICKFIX-REUSE & TC03-W28-WRITER-COST: Snapshot reuse & writer separation", async () => {
		const doc = "Line1 {g1|#1e90ff}A {g1}B\nLine2 {orph}\nLine3 Price $a, {lost} and code `5$`";
		await withControllerHarness(
			{ docA: doc },
			async ({ controller, leafA, getSettings }) => {
				const pluginStub = { settings: getSettings(), connectionController: controller, lastInsertedArrow: null };

				// W24: ConnectionManagerModal computes/reuses 1 snapshot across both lists via cachedManagerSnapshot & LP cache
				getOrComputeLivePreviewScan(leafA.getCmState());
				const mgr = new ConnectionManagerModal({}, leafA.markdownView, pluginStub, "connections");
				mgr.open();
				const firstCache = mgr.cachedManagerSnapshot;
				assert.ok(firstCache);
				const snapA = mgr.resolveAnalysisForSnapshot(mgr.getDocSnapshot());
				const snapB = mgr.resolveAnalysisForSnapshot(mgr.getDocSnapshot());
				assert.equal(snapA, snapB, "W24: repeated renders on identical docRef must reuse exact snapshot object");
				assert.equal(snapA, getOrComputeLivePreviewScan(leafA.getCmState()).snapshot, "W24: manager must reuse LP cached snapshot when docRef matches");

				// W25: Controller evaluateDiagnosticsForEditor reuses LP cache (scanReuseHits increments, scanFullRuns === 0)
				const cm = leafA.editor.cm;
				const beforeTel = controller.getDiagnosticsTelemetry();
				controller.evaluateDiagnosticsForEditor(cm);
				const afterTel = controller.getDiagnosticsTelemetry();
				assert.equal(afterTel.scanReuseHits > beforeTel.scanReuseHits, true, "W25: LP snapshot cache must be reused");
				assert.equal(afterTel.scanFullRuns, beforeTel.scanFullRuns, "W25: zero full rescans on LP hit");

				// Selection move uses structuralCacheByDoc without rescanning
				leafA.select(0, 2);
				controller.refreshVisibleDiagnosticsForView(cm, true);
				assert.equal(controller.getDiagnosticsTelemetry().scanFullRuns, beforeTel.scanFullRuns);

				// W27: AmbiguousDollarQuickFixModal open/close without Fix confirmation leaves note unchanged; IME blocks Fix
				const qfModal = new AmbiguousDollarQuickFixModal({}, leafA.editor, pluginStub);
				qfModal.open();
				assert.equal(leafA.getDoc(), doc);
				leafA.viewProxy.composing = true;
				findStubButton(qfModal.contentEl, "Escape literal '$' (\\$)").click();
				leafA.viewProxy.composing = false;
				assert.equal(leafA.getDoc(), doc);
				qfModal.close();
				assert.equal(leafA.getDoc(), doc);

				// W28: Central atomic writer static & runtime decoupling (zero calls to analyzeDocumentSnapshot/scanDocumentArrowTokens inside writer)
				const quickSrc = readFileSync(resolve(process.cwd(), "src/quickInsertModal.ts"), "utf8");
				const writerStart = quickSrc.indexOf("export function applyAtomicTextChangesWithOutcome");
				const writerEnd = quickSrc.indexOf("export function applyAtomicTextChanges(");
				const writerBody = quickSrc.slice(writerStart, writerEnd);
				assert.equal(/analyzeDocument|scanDocumentArrowTokens|runBoundedMarkdownAnalysis/.test(writerBody), false);
			}
		);
	});

	describe("Phase 2 Final Closure — M09/M10 Selected Intent Identity (REC-M09/M10)", () => {
		test("REC-M09-01: Same-ID target replacement produces zero delete dispatch and invalidates selection", async () => {
			const doc = "{s1|#22c55e|box}Src{/s1}->{s1|box}OldEnd{/s1} and {s2|#1e90ff}A {s2}B.";
			await withControllerHarness({ docA: doc }, async ({ controller, leafA }) => {
				controller.setConnectionMode(leafA.markdownView, true);
				assert.equal(controller.selectConnectionInView(leafA.markdownView, "s1", null), true);

				const endTagStart = doc.indexOf("{s1|box}OldEnd{/s1}");
				const replacement = "{s1|box}NewEnd{/s1}";
				leafA.edit([{ from: endTagStart, to: endTagStart + "{s1|box}OldEnd{/s1}".length, insert: replacement }]);
				const modifiedDoc = leafA.getDoc();

				let dispatches = 0;
				leafA.setDispatchBehavior((s, run) => { dispatches += 1; return run(s); });
				controller.handleDeleteSelected();
				leafA.setDispatchBehavior(null);

				assert.equal(dispatches, 0);
				assert.equal(leafA.getDoc(), modifiedDoc);
				assert.equal(controller.getDebugSnapshot().status, "idle");
			});
		});

		test("REC-M09-02: Partial source-token modification invalidates stale selection with zero delete dispatch", async () => {
			const doc = "{s1|#22c55e|box}Src{/s1}->{s1|box}End{/s1} and {s2|#1e90ff}A {s2}B.";
			await withControllerHarness({ docA: doc }, async ({ controller, leafA }) => {
				controller.setConnectionMode(leafA.markdownView, true);
				assert.equal(controller.selectConnectionInView(leafA.markdownView, "s1", null), true);

				// Modify interior of source start tag (#22c55e -> #ef4444) without moving sourceOffset=0
				const colorIdx = doc.indexOf("#22c55e");
				leafA.edit([{ from: colorIdx, to: colorIdx + "#22c55e".length, insert: "#ef4444" }]);
				const modifiedDoc = leafA.getDoc();

				assert.equal(controller.getDebugSnapshot().status, "idle");
				let dispatches = 0;
				leafA.setDispatchBehavior((s, run) => { dispatches += 1; return run(s); });
				controller.handleDeleteSelected();
				leafA.setDispatchBehavior(null);

				assert.equal(dispatches, 0);
				assert.equal(leafA.getDoc(), modifiedDoc);
			});
		});

		test("REC-M10-01: Selected branch removed preserves surviving relationship with zero delete dispatch", async () => {
			const doc = "{g1|#1e90ff|box}Src{/g1} -> {g1|box}B1{/g1} -> {g1|box}B2{/g1}.";
			await withControllerHarness({ docA: doc }, async ({ controller, leafA }) => {
				controller.setConnectionMode(leafA.markdownView, true);
				// Select Branch 0 (B1) specifically
				assert.equal(controller.selectConnectionInView(leafA.markdownView, "g1", 0), true);

				// Remove B1 while leaving B2 intact (group ends shrink from 2 -> 1)
				const b1Str = " -> {g1|box}B1{/g1}";
				const b1Start = doc.indexOf(b1Str);
				leafA.edit([{ from: b1Start, to: b1Start + b1Str.length, insert: "" }]);
				const survivingDoc = leafA.getDoc();
				assert.equal(survivingDoc, "{g1|#1e90ff|box}Src{/g1} -> {g1|box}B2{/g1}.");

				assert.equal(controller.getDebugSnapshot().status, "idle");
				let dispatches = 0;
				leafA.setDispatchBehavior((s, run) => { dispatches += 1; return run(s); });
				controller.handleDeleteSelected();
				leafA.setDispatchBehavior(null);

				assert.equal(dispatches, 0);
				assert.equal(leafA.getDoc(), survivingDoc);
			});
		});

		test("REC-M10-02: Changed branch identity followed by Undo rejects stale intent", async () => {
			const doc = "{g1|#1e90ff|box}Src{/g1} -> {g1|box}B1{/g1} -> {g1|box}B2{/g1}.";
			await withControllerHarness({ docA: doc }, async ({ controller, leafA }) => {
				controller.setConnectionMode(leafA.markdownView, true);
				assert.equal(controller.selectConnectionInView(leafA.markdownView, "g1", 0), true);

				// Modify branch 0 token tag, then undo back to original text
				const b1Tag = "{g1|box}";
				const b1TagIdx = doc.indexOf(b1Tag);
				leafA.edit([{ from: b1TagIdx, to: b1TagIdx + b1Tag.length, insert: "{g1|box|#ef4444}" }]);
				assert.equal(leafA.undoOnce(), true);
				assert.equal(leafA.getDoc(), doc);

				assert.equal(controller.getDebugSnapshot().status, "idle");
				let dispatches = 0;
				leafA.setDispatchBehavior((s, run) => { dispatches += 1; return run(s); });
				controller.handleDeleteSelected();
				leafA.setDispatchBehavior(null);

				assert.equal(dispatches, 0);
				assert.equal(leafA.getDoc(), doc);
			});
		});

		test("REC-M09-POS: Unrelated edit preserves provably valid selection, deletes cleanly, and undoes atomically", async () => {
			const doc = "{s1|#22c55e|box}Src{/s1}->{s1|box}End{/s1} and {s2|#1e90ff}A {s2}B.";
			await withControllerHarness({ docA: doc }, async ({ controller, leafA }) => {
				controller.setConnectionMode(leafA.markdownView, true);
				assert.equal(controller.selectConnectionInView(leafA.markdownView, "s1", null), true);

				// Unrelated prefix edit shifts offsets cleanly and preserves valid selection for direct delete
				leafA.edit([{ from: 0, to: 0, insert: "Lead " }]);
				const snap = controller.getDebugSnapshot();
				assert.equal(snap.status, "selected");
				assert.equal(leafA.getDoc(), "Lead " + doc);
				controller.handleDeleteSelected();
				assert.equal(leafA.getDoc(), "Lead Src->End and {s2|#1e90ff}A {s2}B.");
			});
			// Isolated harness so delete is in its own CM6 undo step
			const shiftedDoc = "Lead " + doc;
			await withControllerHarness({ docA: shiftedDoc }, async ({ controller, leafA }) => {
				controller.setConnectionMode(leafA.markdownView, true);
				assert.equal(controller.selectConnectionInView(leafA.markdownView, "s1", null), true);
				controller.handleDeleteSelected();
				assert.equal(leafA.getDoc(), "Lead Src->End and {s2|#1e90ff}A {s2}B.");
				assert.equal(leafA.undoOnce(), true);
				assert.equal(leafA.getDoc(), shiftedDoc);
			});
		});

		test("REC-M10-POS: Explicit reselection after branch removal deletes surviving relationship and undoes atomically", async () => {
			const doc = "{g1|#1e90ff|box}Src{/g1} -> {g1|box}B1{/g1} -> {g1|box}B2{/g1}.";
			const survivingDoc = "{g1|#1e90ff|box}Src{/g1} -> {g1|box}B2{/g1}.";
			await withControllerHarness({ docA: doc }, async ({ controller, leafA }) => {
				controller.setConnectionMode(leafA.markdownView, true);
				assert.equal(controller.selectConnectionInView(leafA.markdownView, "g1", 0), true);

				const b1Str = " -> {g1|box}B1{/g1}";
				const b1Start = doc.indexOf(b1Str);
				leafA.edit([{ from: b1Start, to: b1Start + b1Str.length, insert: "" }]);
				assert.equal(leafA.getDoc(), survivingDoc);
				assert.equal(controller.getDebugSnapshot().status, "idle");

				// Same controller permits explicit reselection after invalidation and deletes surviving relationship cleanly
				assert.equal(controller.selectConnectionInView(leafA.markdownView, "g1", 0), true);
				controller.handleDeleteSelected();
				assert.equal(leafA.getDoc(), "Src -> B2.");
			});
			// Isolated harness for single-step CM6 undo verification after explicit reselection
			await withControllerHarness({ docA: survivingDoc }, async ({ controller, leafA }) => {
				controller.setConnectionMode(leafA.markdownView, true);
				assert.equal(controller.selectConnectionInView(leafA.markdownView, "g1", 0), true);
				controller.handleDeleteSelected();
				assert.equal(leafA.getDoc(), "Src -> B2.");
				assert.equal(leafA.undoOnce(), true);
				assert.equal(leafA.getDoc(), survivingDoc);
			});
		});
	});
});




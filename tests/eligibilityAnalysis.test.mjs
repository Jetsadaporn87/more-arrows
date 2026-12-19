import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EditorState } from "@codemirror/state";
import { history, undo, redo } from "@codemirror/commands";
import { loadTsModule } from "./helpers/loadTsModule.mjs";

const ops = await loadTsModule("src/arrowDocumentOps.ts");
const quickModal = await loadTsModule("src/quickInsertModal.ts");
const vp = await loadTsModule("src/arrowsViewPlugin.ts");
const rv = await loadTsModule("src/readingViewArrows.ts");

const {
	ANALYSIS_WORK_BUDGET_B,
	ANALYSIS_WORK_K,
	ANALYSIS_WORK_C,
	INCOMPLETE_TERMINATION_RESERVE,
	computeAnalysisWorkLimit,
	analyzeDocumentSnapshot,
	analyzeDocumentArrows,
	analyzeDocumentArrowsFromTokens,
	scanDocumentArrowTokens,
	allocateNextArrowId,
	allocateNextArrowIdFromSnapshot,
	buildConnectArrowChanges,
	buildEditArrowChanges,
	buildDeleteArrowChanges,
	buildDeleteBranchChanges,
	buildGuidedRepairChanges,
	buildQuickInsertArrowChanges,
	buildReconnectArrowChanges,
	validateConnectRange,
	validateReconnectRange,
	applyTextChanges,
	pairBoxTokensWithinBlocks,
	resolveGroupBranchRefs,
	validateBranchRefAgainstDoc,
	findAllArrowIdsAtOffset,
	findArrowIdAtOffset,
	getLineNumberAtOffset,
	findAmbiguousDollarQuickFixTargets,
	buildAmbiguousDollarQuickFixChanges
} = ops;

const { scanNoteArrowIds, executeAmbiguousDollarQuickFix } = quickModal;
const { getOrComputeLivePreviewScan, scanLivePreviewArrowPosData } = vp;
const { parseDocArrowMeta, ReadingViewDocumentState } = rv;
const svgGen = await loadTsModule("src/svgPathGenerator.ts");

function spanOf(doc, needle, nth = 0) {
	let idx = -1;
	let pos = 0;
	for (let i = 0; i <= nth; i++) {
		idx = doc.indexOf(needle, pos);
		if (idx === -1) throw new Error(`Missing ${JSON.stringify(needle)} in:\n${doc}`);
		pos = idx + needle.length;
	}
	return { from: idx, to: idx + needle.length };
}

function createCm6Harness(initialDoc, { composing = false } = {}) {
	let state = EditorState.create({
		doc: initialDoc,
		extensions: [history()]
	});
	const cm = {
		get state() {
			return state;
		},
		composing,
		dispatch(spec) {
			state = state.update(spec).state;
		}
	};
	const editor = {
		cm,
		getValue() {
			return state.doc.toString();
		}
	};
	return {
		editor,
		getDoc: () => state.doc.toString(),
		undo: () => undo({ state, dispatch: (tr) => { state = state.update(tr).state; } }),
		redo: () => redo({ state, dispatch: (tr) => { state = state.update(tr).state; } })
	};
}

describe("ADR-MA-ELIGIBILITY-001 v1.1 — Eligibility, Safety, Quick Fix & Hard Budget", () => {
	test("BM-01..BM-08 & SC-01..SC-07 host-grounded compatibility and Conservative Wins", () => {
		// BM-01: escaped newline inside inline math
		const bm01 = "$x\\\n{fake}$";
		const s01 = analyzeDocumentSnapshot(bm01);
		assert.deepEqual(s01.tokens, []);
		assert.deepEqual(s01.excludedRanges, [{ from: 0, to: bm01.length }]);

		// BM-02: closed display math across blank line & heading
		const bm02 = "$$\nx\n\n# {fake}\n$$\n{ok}";
		const s02 = analyzeDocumentSnapshot(bm02);
		assert.deepEqual(s02.tokens.map((t) => t.raw), ["{ok}"]);
		assert.deepEqual(s02.excludedRanges, [{ from: 0, to: bm02.indexOf("\n{ok}") }]);

		// SC-01 / BM-03: standalone unclosed $$ extends Math through EOF (no resume at fence)
		const bm03 = "$$\nx\n\n~~~\n{fake}\n~~~\n{ok}";
		const s03 = analyzeDocumentSnapshot(bm03);
		assert.deepEqual(s03.tokens, []);
		assert.deepEqual(analyzeDocumentArrows(bm03).diagnostics, []);
		assert.deepEqual(s03.excludedRanges, [{ from: 0, to: bm03.length }]);

		// BM-04: closed <pre> block across blank line -> {ok} eligible
		const bm04 = "<pre>\n\n# {fake}\n</pre>\n{ok}";
		const s04 = analyzeDocumentSnapshot(bm04);
		assert.deepEqual(s04.tokens.map((t) => t.raw), ["{ok}"]);

		// BM-05: unclosed blockquote <pre> dedent suppresses through EOF
		const bm05 = "> <pre>\n> {fake}\n{ok}";
		assert.deepEqual(analyzeDocumentSnapshot(bm05).tokens, []);

		// BM-06: unclosed midline <pre> suppresses conservatively
		const bm06 = "x <pre>\n\n# {fake}\n{ok}";
		assert.deepEqual(analyzeDocumentSnapshot(bm06).tokens, []);

		// BM-07: unclosed inline code cannot cross blank line (VB-01)
		const bm07 = "Price `x\n\n{ok}";
		assert.deepEqual(analyzeDocumentSnapshot(bm07).tokens.map((t) => t.raw), ["{ok}"]);

		// BM-08: mid-line $$ crossing blank line with standalone $$ closer -> Conservative Wins
		const bm08 = "x $$ y\n\n{ok}\n$$";
		const s08 = analyzeDocumentSnapshot(bm08);
		assert.deepEqual(s08.tokens, []);
		assert.deepEqual(analyzeDocumentArrows(bm08).diagnostics, []);
		assert.ok(s08.suppressionRanges.some((r) => r.reason === "conservative-wins"));

		// SC-06 & SC-07 exact fixtures
		assert.deepEqual(analyzeDocumentSnapshot("$$\n- {real|red}").tokens, []);
		assert.deepEqual(analyzeDocumentSnapshot("$$\n\n- {real|red}").tokens, []);
	});

	test("AC02 & AC03: exact CE01/CE02/CE03/S8 classification separated from suppression envelope", () => {
		const ce02 = "$x_{fake} + \\text{`}$th and `code`";
		const sCe02 = analyzeDocumentSnapshot(ce02);
		assert.deepEqual(sCe02.excludedRanges, [spanOf(ce02, "$x_{fake} + \\text{`}$"), spanOf(ce02, "`code`")]);
		assert.deepEqual(sCe02.ambiguousRanges, []);
		assert.deepEqual(sCe02.tokens, []);

		const ce03 = "Formula $$ x_{fake} + \\text{`} $$ and `code`";
		const sCe03 = analyzeDocumentSnapshot(ce03);
		assert.deepEqual(sCe03.excludedRanges, [spanOf(ce03, "$$ x_{fake} + \\text{`} $$"), spanOf(ce03, "`code`")]);
		assert.deepEqual(sCe03.ambiguousRanges, []);
		assert.deepEqual(sCe03.tokens, []);

		const ce01 = "Price $a, {lost} and code `total is 5$`";
		const sCe01 = analyzeDocumentSnapshot(ce01);
		assert.deepEqual(sCe01.excludedRanges, [{ from: 26, to: 38 }]);
		assert.deepEqual(
			sCe01.ambiguousRanges.map((r) => ({ from: r.from, to: r.to, reason: r.reason })),
			[
				{ from: 6, to: 26, reason: "delimiter-conflict" },
				{ from: 38, to: 39, reason: "delimiter-conflict" }
			]
		);
		assert.deepEqual([...sCe01.uncertainArrowIds].sort(), ["lost"]);
		assert.deepEqual(sCe01.tokens, []);
		assert.deepEqual(findAmbiguousDollarQuickFixTargets(ce01, sCe01).map((t) => t.offset), [6]);

		const ce01Esc = "Price \\$a, {lost} and code `total is 5$`";
		const sEsc = analyzeDocumentSnapshot(ce01Esc);
		assert.deepEqual(sEsc.excludedRanges, [{ from: 27, to: 40 }]);
		assert.deepEqual(sEsc.ambiguousRanges, []);
		assert.deepEqual(sEsc.tokens.map((t) => ({ from: t.from, to: t.to, raw: t.raw })), [
			{ from: 11, to: 17, raw: "{lost}" }
		]);
		assert.deepEqual(findAmbiguousDollarQuickFixTargets(ce01Esc, sEsc), []);

		const s8 = "$x_{fake} + \\text{`}$ and `unmatched";
		const sS8 = analyzeDocumentSnapshot(s8);
		assert.deepEqual(sS8.excludedRanges, [spanOf(s8, "`}$")]);
		assert.deepEqual([...sS8.uncertainArrowIds].sort(), ["`", "fake"]);
		assert.deepEqual(findAmbiguousDollarQuickFixTargets(s8, sS8), []);
	});

	test("AC04, AC05 & AC07: transitive suppression, independent prefix/suffix, and shared consumer snapshot", () => {
		const doc = [
			"Before {p1|#1e90ff} and {p1}.",
			"",
			"Price $a, {lost} and code `total is 5$` tail {later} `",
			"",
			"After {lost|red} and {other|red} and {ok|#22c55e} -> {ok}."
		].join("\n");

		const snap = analyzeDocumentSnapshot(doc);
		const report = analyzeDocumentArrows(doc);
		const cmState = EditorState.create({ doc });
		const lpTokens = scanLivePreviewArrowPosData(cmState);
		const rvMeta = parseDocArrowMeta(doc);

		// Uncertain IDs include lost & later, NOT p1, other, or ok
		assert.equal(snap.uncertainArrowIds.has("lost"), true);
		assert.equal(snap.uncertainArrowIds.has("later"), true);
		assert.equal(snap.uncertainArrowIds.has("p1"), false);
		assert.equal(snap.uncertainArrowIds.has("other"), false);
		assert.equal(snap.uncertainArrowIds.has("ok"), false);

		// All consumers share identical safe eligibility
		assert.deepEqual(
			lpTokens.map((t) => t.arrowData.identifier),
			snap.tokens.map((t) => t.data.identifier)
		);
		assert.equal(rvMeta.has("p1"), true);
		assert.equal(rvMeta.has("ok"), true);
		assert.equal(rvMeta.has("lost"), false);

		// AC05: lost outside envelope is suppressed (no false orphan/unpaired), while unrelated {other|red} keeps its diagnostic!
		assert.deepEqual(
			report.diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["unpaired-start:other"]
		);

		// Raw ID inside definite excluded code does NOT suppress unrelated definite error
		const defExclDoc = "`{reserved}`\n\n{other|red}";
		const defSnap = analyzeDocumentSnapshot(defExclDoc);
		assert.equal(defSnap.lexicalIdInventory.has("reserved"), true);
		assert.equal(defSnap.uncertainArrowIds.has("reserved"), false);
		assert.deepEqual(
			analyzeDocumentArrows(defExclDoc).diagnostics.map((d) => `${d.code}:${d.arrowId}`),
			["unpaired-start:other"]
		);
	});

	test("AC06: real mutation guards, raw lexical ID reservation, and source-native Quick Fix with undo", () => {
		const ce01WithId = "Price $a, {a1} and code `total is 5$`\n\nSafeSrc SafeDst";
		assert.equal(allocateNextArrowId(ce01WithId), "a2");
		assert.equal(scanNoteArrowIds(ce01WithId).nextAutoId, "a2");

		const explicitCollide = buildConnectArrowChanges(ce01WithId, {
			source: spanOf(ce01WithId, "SafeSrc"),
			target: spanOf(ce01WithId, "SafeDst"),
			identifier: "a1",
			style: { color: "#1e90ff", arrowType: "margin" }
		});
		assert.equal(explicitCollide.ok, false);
		assert.equal(explicitCollide.reason, "duplicate-id");

		const autoConnect = buildConnectArrowChanges(ce01WithId, {
			source: spanOf(ce01WithId, "SafeSrc"),
			target: spanOf(ce01WithId, "SafeDst"),
			style: { color: "#1e90ff", arrowType: "margin" }
		});
		assert.equal(autoConnect.ok, true);
		assert.equal(autoConnect.arrowId, "a2");
		const afterConnect = applyTextChanges(ce01WithId, autoConnect.changes);
		assert.ok(afterConnect.includes("{a2|#1e90ff}"));

		// Reject operations inside envelope or targeting uncertain IDs
		assert.equal(
			validateConnectRange(ce01WithId, spanOf(ce01WithId, "lost" in {} ? "" : "$a"), { isBox: false }).reason,
			"excluded-context"
		);
		const sameIdOutside = "Before {lost|red}\n\nPrice $a, {lost} and code `total is 5$`";
		assert.deepEqual(
			buildEditArrowChanges(sameIdOutside, "lost", { identifier: "lost", color: "#ef4444", type: "margin" }, "lost"),
			[]
		);
		assert.deepEqual(buildDeleteArrowChanges(sameIdOutside, "lost"), []);

		// Quick Fix: cancel, IME composing, stale revision, confirmed atomic undo/redo
		const qDoc = "Price $a, {lost} and code `total is 5$`";
		const harness = createCm6Harness(qDoc);
		assert.equal(
			executeAmbiguousDollarQuickFix(harness.editor, {
				targetOffset: 6,
				expectedDocText: qDoc,
				userConfirmed: false
			}).applied,
			false
		);
		assert.equal(harness.getDoc(), qDoc);

		assert.equal(
			executeAmbiguousDollarQuickFix(harness.editor, {
				targetOffset: 6,
				expectedDocText: qDoc,
				userConfirmed: true,
				isComposing: true
			}).reason,
			"ime-composing"
		);
		assert.equal(harness.getDoc(), qDoc);

		assert.equal(
			executeAmbiguousDollarQuickFix(harness.editor, {
				targetOffset: 6,
				expectedDocText: qDoc + " stale",
				userConfirmed: true
			}).reason,
			"stale-revision"
		);
		assert.equal(harness.getDoc(), qDoc);

		const fixed = executeAmbiguousDollarQuickFix(harness.editor, {
			targetOffset: 6,
			expectedDocText: qDoc,
			userConfirmed: true
		});
		assert.equal(fixed.applied, true);
		assert.equal(harness.getDoc(), "Price \\$a, {lost} and code `total is 5$`");
		assert.deepEqual(fixed.postSnapshot.tokens.map((t) => t.raw), ["{lost}"]);
		assert.equal(harness.undo(), true);
		assert.equal(harness.getDoc(), qDoc);
		assert.equal(harness.redo(), true);
		assert.equal(harness.getDoc(), "Price \\$a, {lost} and code `total is 5$`");
	});

	test("AC08: hard work bounds, zero overshoot, phase exhaustion, and adversarial O(N) safety", () => {
		assert.equal(ANALYSIS_WORK_BUDGET_B, 67_109_888);
		assert.equal(ANALYSIS_WORK_K, 64);
		assert.equal(ANALYSIS_WORK_C, 1_024);
		assert.equal(INCOMPLETE_TERMINATION_RESERVE, 64);

		// Test-only override cannot exceed approved L(N)
		const shortDoc = "Valid {p1|#1e90ff} -> {p1}\n\n" + "Tail word ".repeat(80);
		const Lshort = computeAnalysisWorkLimit(shortDoc.length);
		const clampedSnap = analyzeDocumentSnapshot(shortDoc, { workBudgetOverride: 999_999_999 });
		assert.equal(clampedSnap.work.limit, Lshort);
		assert.ok(clampedSnap.work.total <= clampedSnap.work.limit);

		// Tiny budget exhaustion BEFORE / DURING Phase 1 inventory: fail closed
		for (const tiny of [0, 10, 50, 200]) {
			const s = analyzeDocumentSnapshot(shortDoc, { workBudgetOverride: tiny });
			assert.ok(s.work.total <= s.work.limit, `overshoot at tiny=${tiny}: ${s.work.total} > ${s.work.limit}`);
			assert.equal(s.analysisIncomplete, true);
			assert.equal(s.inventoryComplete, false);
			assert.deepEqual(s.tokens, []);
			assert.equal(
				buildConnectArrowChanges(shortDoc, {
					source: spanOf(shortDoc, "Tail"),
					target: spanOf(shortDoc, "word", 1),
					style: { color: "#1e90ff", arrowType: "margin" }
				}, { workBudgetOverride: tiny }).ok,
				false
			);
		}

		// Exhaustion during Phase 2 with complete Phase 1 inventory -> verified independent prefix preserved, shared ID suppressed
		const prefixDoc = "Safe {pre|#1e90ff} to {pre}. Cross {c1|#22c55e} to {c1}.\n\n" +
			"Filler text before tail ".repeat(60) + "{c1}";
		// Give enough budget for Phase 1 (~2x len) + ~1500 units
		const phase2Budget = prefixDoc.length * 2 + 1200;
		const midSnap = analyzeDocumentSnapshot(prefixDoc, { workBudgetOverride: phase2Budget });
		assert.ok(midSnap.work.total <= midSnap.work.limit);
		assert.equal(midSnap.inventoryComplete, true);
		assert.equal(midSnap.analysisIncomplete, true);
		assert.ok(midSnap.incompleteFrom !== null && midSnap.incompleteFrom > 0);
		assert.ok(midSnap.tokens.some((t) => t.data.identifier === "pre"), "independent verified prefix survives");
		assert.equal(midSnap.tokens.some((t) => t.data.identifier === "c1"), false, "prefix ID appearing in incomplete tail suppressed");

		// Adversarial many unclosed/nested same-ID boxes + unsafe ranges -> strictly O(N), within L(N)
		const adv = "{b1|box}".repeat(600) + " tail\n\nPrice $a, {lost} and code `total is 5$`";
		const advSnap = analyzeDocumentSnapshot(adv);
		assert.equal(advSnap.analysisIncomplete, false);
		assert.equal(advSnap.inventoryComplete, true);
		assert.ok(advSnap.work.total <= advSnap.work.limit);
		assert.ok(advSnap.work.stages);
		const advStageSum = Object.values(advSnap.work.stages).reduce((a, b) => a + b, 0);
		assert.equal(advStageSum, advSnap.work.total);
		assert.equal(
			advSnap.work.sourceText +
				advSnap.work.grammarState +
				advSnap.work.idInventory +
				advSnap.work.rangesTokens +
				advSnap.work.snapshotTermination,
			advSnap.work.total
		);

		// Adversarial deeply nested boxes wrapping large whitespace span (must stay O(N), complete)
		const bigEmptyNest =
			"{a1|box}".repeat(120) +
			" ".repeat(15_000) +
			"{/a1}".repeat(120) +
			"\n\nSafe {ok|#1e90ff} -> {ok}";
		const bigNestSnap = analyzeDocumentSnapshot(bigEmptyNest);
		assert.equal(bigNestSnap.analysisIncomplete, false);
		assert.ok(bigNestSnap.work.total <= bigNestSnap.work.limit);
		assert.ok(bigNestSnap.diagnosticsReport.diagnostics.some((d) => d.code === "empty-box"));

		// Stage-by-stage exhaustion proof: inventory, crNormalization, grammar, extraction, unsafeDependency, relationshipDiagnostics
		const stageDoc =
			"Safe {pre|#1e90ff} to {pre}.\r" +
			"Price $a, {lost} and code `total is 5$`\r" +
			"{u1|box} text {/u1} and {tail|red}";
		const checkWorkAccounting = (snap, expectedIncomplete = true) => {
			assert.ok(snap.work.total <= snap.work.limit, `overshoot: ${snap.work.total} > ${snap.work.limit}`);
			assert.equal(snap.analysisIncomplete, expectedIncomplete);
			const catSum =
				snap.work.sourceText +
				snap.work.grammarState +
				snap.work.idInventory +
				snap.work.rangesTokens +
				snap.work.snapshotTermination;
			assert.equal(catSum, snap.work.total);
			const stageSum = Object.values(snap.work.stages).reduce((a, b) => a + b, 0);
			assert.equal(stageSum, snap.work.total);
		};

		// Exhaustion during inventory & tiny budgets (including 0, 1, 5, 64)
		for (const tiny of [0, 1, 5, 10, 64]) {
			const tinySnap = analyzeDocumentSnapshot(stageDoc, { workBudgetOverride: tiny });
			checkWorkAccounting(tinySnap, true);
			assert.equal(tinySnap.inventoryComplete, false);
			assert.deepEqual(tinySnap.tokens, []);
			assert.deepEqual(tinySnap.diagnosticsReport.groups, []);
			assert.deepEqual(tinySnap.diagnosticsReport.diagnostics, []);
		}

		// Exhaustion during crNormalization
		const crExh = analyzeDocumentSnapshot(stageDoc, { stageWorkCaps: { crNormalization: 5 } });
		checkWorkAccounting(crExh, true);
		assert.equal(crExh.work.exhaustedStage, "crNormalization");
		assert.equal(crExh.work.budgetExhausted, true);

		// Exhaustion during grammar (after verified {pre} prefix)
		const gramExh = analyzeDocumentSnapshot(stageDoc, { stageWorkCaps: { grammar: 150 } });
		checkWorkAccounting(gramExh, true);
		assert.equal(gramExh.work.exhaustedStage, "grammar");
		assert.ok(gramExh.tokens.some((t) => t.data.identifier === "pre"));
		assert.equal(gramExh.tokens.some((t) => t.data.identifier === "lost"), false);
		assert.equal(gramExh.tokens.some((t) => t.data.identifier === "tail"), false);

		// Exhaustion during extraction / unsafeDependency / relationshipDiagnostics -> fail closed (0 leaked tokens/diags)
		for (const stage of ["extraction", "unsafeDependency", "relationshipDiagnostics"]) {
			const phase3Exh = analyzeDocumentSnapshot(stageDoc, { stageWorkCaps: { [stage]: 2 } });
			checkWorkAccounting(phase3Exh, true);
			assert.equal(phase3Exh.work.budgetExhausted, true);
			assert.equal(phase3Exh.work.exhaustedStage, stage);
			assert.equal(phase3Exh.incompleteFrom, 0);
			assert.deepEqual(phase3Exh.tokens, []);
			assert.deepEqual(phase3Exh.diagnosticsReport.groups, []);
			assert.deepEqual(phase3Exh.diagnosticsReport.diagnostics, []);
		}

		// Standalone analyzeDocumentArrowsFromTokens & analyzeDocumentArrows honor WorkBudget strictly
		const fullSnap = analyzeDocumentSnapshot("A {p1|#1e90ff} -> {p1} and {b1|box} mid {/b1} and {orph}");
		const fullReport = analyzeDocumentArrows("A {p1|#1e90ff} -> {p1} and {b1|box} mid {/b1} and {orph}");
		assert.ok(fullReport.work && fullReport.work.total <= fullReport.work.limit);
		assert.equal(fullReport.work.total, analyzeDocumentSnapshot("A {p1|#1e90ff} -> {p1} and {b1|box} mid {/b1} and {orph}").work.total);
		const exhReport = analyzeDocumentArrowsFromTokens(fullSnap.tokens, "A {p1|#1e90ff} -> {p1} and {b1|box} mid {/b1} and {orph}", fullSnap.blockInfo, { workBudgetOverride: 4 });
		assert.equal(exhReport.work.budgetExhausted, true);
		assert.ok(exhReport.work.total <= exhReport.work.limit);
		assert.deepEqual(exhReport.groups, []);
		assert.deepEqual(exhReport.diagnostics, []);

		// LP/RV shared snapshot reuse parity
		const lpDoc = "{b1|#1e90ff|box}Hello{/b1} -> {b1}";
		const lpState = EditorState.create({ doc: lpDoc });
		const lpTokens = scanLivePreviewArrowPosData(lpState);
		const cached = vp.getCachedLivePreviewScan(lpState);
		assert.ok(cached && cached.snapshot.diagnosticsReport.groups.length === 1);
		assert.equal(lpTokens.length, 3);
		const rvMeta = parseDocArrowMeta(lpDoc);
		assert.equal(rvMeta.get("b1")?.ends.length, 1);

		// Linear scaling check across 10k / 20k / 40k normal docs
		const unit = "# H {a|#1e90ff}->{a}\n\nParagraph {b|#22c55e} to {b} `code {fake}` $x_{m}$.\n\n";
		const w1 = analyzeDocumentSnapshot(unit.repeat(120)).work.total;
		const w2 = analyzeDocumentSnapshot(unit.repeat(240)).work.total;
		const w4 = analyzeDocumentSnapshot(unit.repeat(480)).work.total;
		assert.ok(w2 < w1 * 2.2 && w4 < w2 * 2.2, `Expected linear work scaling, got w1=${w1}, w2=${w2}, w4=${w4}`);
	});

	test("NC1, NC2 & NC3 negative controls (real unsafe doubles must be rejected by verifier predicates)", () => {
		const ce01 = "Price $a, {lost} and code `total is 5$`";
		const ce01a1 = "Price $a, {a1} and code `total is 5$`\n\nWord1 Word2";
		const mixed = "Valid {p1|#1e90ff} -> {p1} and {other|red}\n\n" + ce01;

		// Exact verifier predicates
		const verifyNC1Predicate = (snap, forbiddenIds) => {
			for (const id of forbiddenIds) {
				assert.equal(
					snap.tokens.some((t) => t.data.identifier === id),
					false,
					`NC1 violation: conflicting token "${id}" leaked as eligible`
				);
			}
		};
		const verifyNC2Predicate = (connectBuilder, doc) => {
			const collisionRes = connectBuilder(doc, {
				source: spanOf(doc, "Word1"),
				target: spanOf(doc, "Word2"),
				identifier: "a1",
				style: { color: "#1e90ff", arrowType: "margin" }
			});
			assert.equal(collisionRes.ok, false, "NC2 violation: accepted forbidden raw ID collision a1");
			const unsafeSelRes = connectBuilder(doc, {
				source: { from: 10, to: 14 },
				target: spanOf(doc, "Word2"),
				style: { color: "#1e90ff", arrowType: "margin" }
			});
			assert.equal(unsafeSelRes.ok, false, "NC2 violation: accepted unsafe selection inside CE01");
		};
		const verifyNC3Predicate = (snap, report) => {
			assert.deepEqual(
				snap.tokens.map((t) => t.raw),
				["{p1|#1e90ff}", "{p1}", "{other|red}"],
				"NC3 violation: blanket suppression stripped independent verified prefix tokens"
			);
			assert.deepEqual(
				report.diagnostics.map((d) => `${d.code}:${d.arrowId}`),
				["unpaired-start:other"],
				"NC3 violation: blanket suppression dropped unrelated definite diagnostic"
			);
		};

		// 1) Deliberate unsafe doubles MUST trigger assertion failures under each predicate
		const unsafeNC1Double = {
			tokens: [{ from: 10, to: 16, raw: "{lost}", data: { identifier: "lost", isStart: false, isBox: false, isBoxClosing: false } }]
		};
		assert.throws(() => verifyNC1Predicate(unsafeNC1Double, ["lost"]), /NC1 violation/);

		const unsafeNC2PermissiveBuilder = () => ({ ok: true, changes: [] });
		assert.throws(() => verifyNC2Predicate(unsafeNC2PermissiveBuilder, ce01a1), /NC2 violation/);

		const unsafeNC3BlanketSnap = { tokens: [] };
		const unsafeNC3BlanketReport = { diagnostics: [] };
		assert.throws(
			() => verifyNC3Predicate(unsafeNC3BlanketSnap, unsafeNC3BlanketReport),
			/NC3 violation/
		);

		// 2) Real candidate MUST satisfy ALL three predicates cleanly
		verifyNC1Predicate(analyzeDocumentSnapshot(ce01), ["lost"]);
		assert.equal(scanDocumentArrowTokens(ce01).length, 0);

		verifyNC2Predicate(buildConnectArrowChanges, ce01a1);

		verifyNC3Predicate(analyzeDocumentSnapshot(mixed), analyzeDocumentArrows(mixed));
	});

	test("B01–B18 (P1): Conservative Work Accounting hardening across W01–W18", () => {
		const assertBounded = (doc, options, label) => {
			const snap = analyzeDocumentSnapshot(doc, options);
			assert.ok(
				snap.work.total <= snap.work.limit,
				`${label}: work overshoot (${snap.work.total} > ${snap.work.limit})`
			);
			const sumStages =
				snap.work.stages.inventory +
				snap.work.stages.crNormalization +
				snap.work.stages.grammar +
				snap.work.stages.extraction +
				snap.work.stages.unsafeDependency +
				snap.work.stages.relationshipDiagnostics +
				snap.work.stages.termination;
			assert.equal(snap.work.total, sumStages, `${label}: stage sum mismatch`);
			assert.equal(snap.work.limit, computeAnalysisWorkLimit(doc.length) >= snap.work.limit ? snap.work.limit : -1);
			return snap;
		};

		// B05 (A-F01 HIGH): single-line inline code span spam with zero LF must scale O(N), never Theta(N^2)
		const singleLine500 = "`x` ".repeat(500);
		const singleLine1000 = "`x` ".repeat(1000);
		const singleLine2000 = "`x` ".repeat(2000);
		const sl5 = assertBounded(singleLine500, undefined, "B05_500");
		const sl10 = assertBounded(singleLine1000, undefined, "B05_1000");
		const sl20 = assertBounded(singleLine2000, undefined, "B05_2000");
		assert.equal(sl5.analysisIncomplete, false);
		assert.equal(sl10.analysisIncomplete, false);
		assert.equal(sl20.analysisIncomplete, false);
		assert.equal(sl20.excludedRanges.length, 2000);
		assert.ok(
			sl20.work.total < sl10.work.total * 2.2,
			`B05 expected linear scaling on single-line inline code, got w1000=${sl10.work.total}, w2000=${sl20.work.total}`
		);

		// B02 / B03: Complex pipe-heavy token + incomplete Phase 1 early abort without Set-copy overshoot
		const pipeToken = `{a1|box|${"opt|".repeat(400)}}`;
		const sPipeSmallCap = assertBounded(pipeToken, { workBudgetOverride: 200 }, "B02_pipe_cap");
		assert.equal(sPipeSmallCap.inventoryComplete, false);
		assert.equal(sPipeSmallCap.analysisIncomplete, true);

		const manyIds = Array.from({ length: 1200 }, (_, i) => `{id${i}}`).join(" ");
		const sManyIdsCap = assertBounded(manyIds, { stageWorkCaps: { inventory: 3500 } }, "B03_many_ids");
		assert.equal(sManyIdsCap.inventoryComplete, false);
		assert.equal(sManyIdsCap.analysisIncomplete, true);
		assert.ok(sManyIdsCap.uncertainArrowIds.size > 0);

		// B04: Standalone CR normalization bounded cleanly
		const crDoc = "Line 1 {a1|#1e90ff} -> {a1}\rLine 2 {b1|red} -> {b1}\rLine 3";
		const sCrFull = assertBounded(crDoc, undefined, "B04_cr_full");
		assert.equal(sCrFull.tokens.length, 4);
		const sCrTight = assertBounded(crDoc.repeat(40), { stageWorkCaps: { crNormalization: 300 } }, "B04_cr_cap");
		assert.equal(sCrTight.analysisIncomplete, true);

		// B06 / B07: Long single line with fence/heading/HTML attr and interruption checks
		const longHtmlLine = `<code data-x="${"v".repeat(4000)}">{fake}</code> {real|#22c55e} -> {real}`;
		const sHtml = assertBounded(longHtmlLine, undefined, "B07_long_html_attr");
		assert.deepEqual(
			sHtml.tokens.map((t) => t.raw),
			["{real|#22c55e}", "{real}"]
		);
		const sHtmlCap = assertBounded(
			`<code data-x="${"v".repeat(4000)}">x`,
			{ stageWorkCaps: { grammar: 600 } },
			"B07_html_attr_cap"
		);
		assert.equal(sHtmlCap.analysisIncomplete, true);

		// B08 (A-F02 HIGH): Huge opening tick run & distinct-length unclosed backticks before long line
		const hugeTicks = "`".repeat(25000);
		const sHugeTicksCap = assertBounded(hugeTicks, { workBudgetOverride: 8000 }, "B08_huge_ticks");
		assert.equal(sHugeTicksCap.analysisIncomplete, true);
		const distinctTicks100 =
			Array.from({ length: 80 }, (_, k) => "`".repeat((k % 15) + 1) + " t").join(" ") +
			"\n" +
			"x".repeat(20000);
		const distinctTicks200 =
			Array.from({ length: 160 }, (_, k) => "`".repeat((k % 15) + 1) + " t").join(" ") +
			"\n" +
			"x".repeat(40000);
		const sDt1 = assertBounded(distinctTicks100, undefined, "B08_dt1");
		const sDt2 = assertBounded(distinctTicks200, undefined, "B08_dt2");
		assert.ok(
			sDt2.work.total < sDt1.work.total * 2.25,
			`B08 distinct ticks expected linear scaling: dt1=${sDt1.work.total}, dt2=${sDt2.work.total}`
		);

		// B09 / B10 (A-F03): Inline math multiline code span semantics + display math single-line $$ scaling
		const mlCodeBeforeNlConflict = "$foo `a$ \n b` {real|#1e90ff} -> {real}";
		const sMlcConflict = assertBounded(mlCodeBeforeNlConflict, undefined, "B09_mlc_before_nl");
		assert.ok(sMlcConflict.ambiguousRanges.length > 0 && sMlcConflict.suppressionRanges.length > 0);

		const mlCodeAfterNlSafe = "$foo `a \n b$` {real|#1e90ff} -> {real}";
		const sMlcSafe = assertBounded(mlCodeAfterNlSafe, undefined, "B09_mlc_after_nl");
		assert.deepEqual(
			sMlcSafe.tokens.map((t) => t.raw),
			["{real|#1e90ff}", "{real}"]
		);

		const manyBackslashes = "\\".repeat(4000) + "$x + \\text{`}$";
		assertBounded(manyBackslashes, undefined, "B09_backslashes");

		const singleLineDisplay250 = `${"$$ ".repeat(250)}${"a".repeat(15000)} {ok|#22c55e} -> {ok}`;
		const singleLineDisplay500 = `${"$$ ".repeat(500)}${"a".repeat(30000)} {ok|#22c55e} -> {ok}`;
		const sD1 = assertBounded(singleLineDisplay250, undefined, "B10_disp_250");
		const sD2 = assertBounded(singleLineDisplay500, undefined, "B10_disp_500");
		assert.equal(sD1.tokens.length, 2);
		assert.equal(sD2.tokens.length, 2);
		assert.ok(
			sD2.work.total < sD1.work.total * 2.25,
			`B10 display math single-line scaling: d1=${sD1.work.total}, d2=${sD2.work.total}`
		);

		// B11–B17: Unsafe span IDs, nested boxes, unsorted/duplicate diagnostics under tight Phase 3 stage caps
		const complexDiagDoc =
			"{b1|#1e90ff|box}{b1|box}text{/b1} {s1|#22c55e} {s1|red} {orph} {e1|#fff|box}{/e1} " +
			"Price $a, {lost} and code `total is 5$`\n\n";
		const sDiagFull = assertBounded(complexDiagDoc, undefined, "B16_complex");
		assert.ok(sDiagFull.diagnosticsReport.diagnostics.length >= 4);
		assert.deepEqual(pairBoxTokensWithinBlocks([], complexDiagDoc).pairs.size, 0);

		for (const stage of ["extraction", "unsafeDependency", "relationshipDiagnostics"]) {
			const sCap = assertBounded(complexDiagDoc.repeat(20), { stageWorkCaps: { [stage]: 5 } }, `B17_${stage}`);
			assert.equal(sCap.analysisIncomplete, true);
			assert.equal(sCap.tokens.length, 0);
			assert.equal(sCap.diagnosticsReport.diagnostics.length, 0);
		}

		// B18 negative control: scaling guard catches synthetic quadratic growth
		const isLinearPair = (w1, w2) => w2 < w1 * 2.2;
		assert.equal(isLinearPair(sl10.work.total, sl20.work.total), true);
		assert.equal(isLinearPair(1000, 4000), false, "Negative control must reject quadratic growth");
	});

	test("B19–B29 (P2): Consumer snapshot reuse, W21/W22/W24 alignment & W29 read-only audit", () => {
		// B19: Live Preview Text-keyed snapshot reuse
		const doc = "{outer|#1e90ff|box}{inner|#22c55e|box}Text{/inner}{/outer} -> {outer} -> {inner}\n\n{orph}";
		const lpState = EditorState.create({ doc });
		const lpCached1 = getOrComputeLivePreviewScan(lpState);
		const lpCached2 = getOrComputeLivePreviewScan(lpState);
		assert.equal(lpCached1.snapshot, lpCached2.snapshot);
		const lpTokens = scanLivePreviewArrowPosData(lpState);
		assert.ok(lpTokens.length >= 6);

		// B20: Reading View snapshot reuse + incomplete propagation
		const rvDocState = new ReadingViewDocumentState();
		const incSnap = analyzeDocumentSnapshot(doc.repeat(10), { workBudgetOverride: 120 });
		rvDocState.updateDocMeta(doc.repeat(10), incSnap);
		assert.equal(rvDocState.lastAnalysisIncomplete, incSnap.analysisIncomplete);
		assert.deepEqual(
			Array.from(parseDocArrowMeta(doc, lpCached1.snapshot).keys()).sort(),
			["inner", "outer"]
		);

		// B21: findAllArrowIdsAtOffset / findArrowIdAtOffset reuse snapshot.boxPairing + incomplete bounds
		const textOff = doc.indexOf("Text");
		assert.deepEqual(findAllArrowIdsAtOffset(doc, textOff, lpCached1.snapshot), ["inner", "outer"]);
		assert.equal(findArrowIdAtOffset(doc, textOff, lpCached1.snapshot), "inner");
		if (incSnap.incompleteFrom !== null && incSnap.incompleteFrom < doc.length * 10) {
			assert.deepEqual(
				findAllArrowIdsAtOffset(doc.repeat(10), incSnap.incompleteFrom, incSnap),
				[]
			);
		}

		// B22: scanNoteArrowIds reuses snapshot & fails closed on incomplete inventory
		const scannedFull = scanNoteArrowIds(doc, lpCached1.snapshot);
		assert.equal(scannedFull.inventoryComplete, true);
		assert.equal(scannedFull.analysisIncomplete, false);
		assert.equal(scannedFull.nextAutoId, "a1");

		const scannedInc = scanNoteArrowIds("{a1} {a2}", {
			...analyzeDocumentSnapshot("{a1} {a2}"),
			inventoryComplete: false,
			analysisIncomplete: true
		});
		assert.equal(scannedInc.inventoryComplete, false);
		assert.equal(scannedInc.nextAutoId, null);

		// B23 / B24: resolveGroupBranchRefs, validateBranchRefAgainstDoc, getLineNumberAtOffset(..., blockInfo)
		const resolved = resolveGroupBranchRefs(doc, "outer", "n.md", 1, {
			tokens: lpCached1.tokens,
			blockInfo: lpCached1.blockInfo,
			snapshot: lpCached1.snapshot
		});
		assert.equal(resolved.valid, true);
		assert.equal(resolved.branches.length, 1);
		assert.equal(
			validateBranchRefAgainstDoc(doc, resolved.branches[0], {
				tokens: lpCached1.tokens,
				blockInfo: lpCached1.blockInfo,
				snapshot: lpCached1.snapshot
			}).valid,
			true
		);
		assert.equal(
			getLineNumberAtOffset(doc, doc.indexOf("{orph}"), lpCached1.blockInfo),
			3
		);

		// B26 / B27: precomputedSnapshot propagation in builders + repair
		const delBranchRes = buildDeleteBranchChanges(doc, resolved.branches[0], lpCached1.snapshot);
		assert.equal(delBranchRes.ok, true);
		const repairRes = buildGuidedRepairChanges(
			doc,
			{ kind: "remove-orphan-end", arrowId: "orph", token: { from: doc.indexOf("{orph}"), to: doc.indexOf("{orph}") + 6, raw: "{orph}" } },
			lpCached1.snapshot
		);
		assert.equal(repairRes.ok, true);

		// B29: Static read-only audit of renderer & path-math modules (W29)
		for (const relPath of [
			"src/arrowsManager.ts",
			"src/svgOverlayRenderer.ts",
			"src/svgPathGenerator.ts"
		]) {
			const src = readFileSync(relPath, "utf8");
			assert.equal(src.includes("arrowDocumentOps"), false, `${relPath} must remain decoupled from document analysis/ops`);
			assert.equal(/scanDocumentArrowTokens|analyzeDocument|cm\.dispatch|replaceSelection/.test(src), false, `${relPath} must remain presentation-only read-only`);
		}
	});

	test("TC-03 Priority 3 Work Accounting Coverage Matrix (W06, W07, W11-W16, W18, W26, W29)", () => {
		const assertBounded = (doc, options, label) => {
			const snap = analyzeDocumentSnapshot(doc, options);
			assert.ok(snap.work.total <= snap.work.limit, `${label}: overshoot ${snap.work.total} > ${snap.work.limit}`);
			const sumStages =
				snap.work.stages.inventory +
				snap.work.stages.crNormalization +
				snap.work.stages.grammar +
				snap.work.stages.extraction +
				snap.work.stages.unsafeDependency +
				snap.work.stages.relationshipDiagnostics +
				snap.work.stages.termination;
			assert.equal(snap.work.total, sumStages, `${label}: stage sum mismatch`);
			return snap;
		};

		// W06: Deep nested blockquotes/lists & fence dedent work scaling + cap
		const makeNested = (depth, reps) =>
			Array.from({ length: reps }, (_, r) => `${"> - ".repeat(depth)}Item ${r} \`c${r}\`\n\n`).join("");
		const sW06_1 = assertBounded(makeNested(12, 20), undefined, "W06_depth12_20");
		const sW06_2 = assertBounded(makeNested(12, 40), undefined, "W06_depth12_40");
		assert.equal(sW06_1.analysisIncomplete, false);
		assert.ok(sW06_2.work.total < sW06_1.work.total * 2.25, `W06 linear scaling: ${sW06_1.work.total} -> ${sW06_2.work.total}`);
		const sW06Cap = assertBounded(makeNested(16, 40), { stageWorkCaps: { grammar: 150 } }, "W06_cap");
		assert.equal(sW06Cap.analysisIncomplete, true);
		assert.ok(sW06Cap.work.stages.grammar <= 150);

		// W07: Unclosed HTML comment & repeated unclosed <code> tags scaling + cap
		const unclosedComment = `<!-- ${"x".repeat(20000)}`;
		const sW07CommentCap = assertBounded(unclosedComment, { stageWorkCaps: { grammar: 400 } }, "W07_comment_cap");
		assert.equal(sW07CommentCap.analysisIncomplete, true);
		assert.ok(sW07CommentCap.work.stages.grammar <= 400);
		const repeatedHtml1 = '<code data-a="1">x '.repeat(150);
		const repeatedHtml2 = '<code data-a="1">x '.repeat(300);
		const sH1 = assertBounded(repeatedHtml1, undefined, "W07_h1");
		const sH2 = assertBounded(repeatedHtml2, undefined, "W07_h2");
		assert.ok(sH2.work.total < sH1.work.total * 2.25, `W07 unclosed <code> scaling: ${sH1.work.total} -> ${sH2.work.total}`);

		// W11: Masking & range-order fail-closed when budget exhausts before chunks.join
		const w11Doc = Array.from({ length: 40 }, (_, k) => `$$a_${k}$$ ` + "`c` ").join("") + "{ok|#22c55e} -> {ok}";
		const sW11Full = assertBounded(w11Doc, undefined, "W11_full");
		assert.equal(sW11Full.blockInfo.masked.length, w11Doc.length);
		for (let i = 1; i < sW11Full.excludedRanges.length; i++) {
			assert.ok(sW11Full.excludedRanges[i - 1].to <= sW11Full.excludedRanges[i].from);
		}
		const grammarUsed = sW11Full.work.stages.grammar;
		const sW11Cap = assertBounded(w11Doc, { stageWorkCaps: { grammar: Math.max(10, Math.floor(grammarUsed * 0.6)) } }, "W11_cap");
		assert.equal(sW11Cap.analysisIncomplete, true);
		assert.equal(sW11Cap.tokens.length, 0);

		// W12: Bounded extraction prevents scanning long token-free suffix beyond budget
		const w12Doc = "{a1|#1e90ff} {a1} " + "p".repeat(40000) + "{tail}";
		const sW12Full = assertBounded(w12Doc, undefined, "W12_full");
		assert.equal(sW12Full.tokens.length, 3);
		const sW12Cap = assertBounded(w12Doc, { stageWorkCaps: { extraction: 200 } }, "W12_cap");
		assert.equal(sW12Cap.analysisIncomplete, true);
		assert.equal(sW12Cap.tokens.length, 0);
		assert.ok(sW12Cap.work.stages.extraction <= 200);

		// W13: scanDisjointUnsafeIds bounds long unsafe spans & preserves independent prefix
		const w13Prefix = "Safe {p1|#1e90ff} {p1}. ";
		const w13Span1 = "Price $a, " + "{u1} ".repeat(400) + "`5$`";
		const w13Span2 = "Price $a, " + "{u1} ".repeat(800) + "`5$`";
		const sW13_1 = assertBounded(w13Prefix + w13Span1, undefined, "W13_1");
		const sW13_2 = assertBounded(w13Prefix + w13Span2, undefined, "W13_2");
		assert.equal(sW13_1.tokens.length, 2);
		assert.equal(sW13_1.uncertainArrowIds.has("u1"), true);
		assert.ok(sW13_2.work.total < sW13_1.work.total * 2.25);
		const sW13Cap = assertBounded(w13Prefix + w13Span2, { stageWorkCaps: { unsafeDependency: 500 } }, "W13_cap");
		assert.equal(sW13Cap.analysisIncomplete, true);
		assert.equal(sW13Cap.tokens.length, 0);
		assert.ok(sW13Cap.work.stages.unsafeDependency <= 500);

		// W14: Many P boxes + many U disjoint unsafe islands + spanning box scaling & cap
		const makeBoxUnsafe = (count) =>
			"{spanB|#1e90ff|box}Start " +
			Array.from({ length: count }, (_, k) => `{b${k}|box}X{/b${k}} Price $a, {u${k}} \`5$\``).join(" ") +
			" End{/spanB} -> {spanB}";
		const sW14_1 = assertBounded(makeBoxUnsafe(100), undefined, "W14_100");
		const sW14_2 = assertBounded(makeBoxUnsafe(200), undefined, "W14_200");
		assert.equal(sW14_1.uncertainArrowIds.has("spanB"), true);
		assert.ok(sW14_2.work.total < sW14_1.work.total * 2.35, `W14 scaling: ${sW14_1.work.total} -> ${sW14_2.work.total}`);
		const sW14Cap = assertBounded(makeBoxUnsafe(200), { stageWorkCaps: { unsafeDependency: 100 } }, "W14_cap");
		assert.equal(sW14Cap.analysisIncomplete, true);

		// W15: Pairing charges before token-sized Int32Array allocation on large box doc under tiny budget
		const manyBoxes = Array.from({ length: 1500 }, (_, k) => `{b${k}|box}x{/b${k}}`).join(" ");
		const sW15Tiny = assertBounded(manyBoxes, { workBudgetOverride: 50 }, "W15_tiny");
		assert.equal(sW15Tiny.analysisIncomplete, true);
		assert.equal(sW15Tiny.tokens.length, 0);
		const sW15ExtCap = assertBounded(manyBoxes, { stageWorkCaps: { extraction: 100 } }, "W15_extCap");
		assert.equal(sW15ExtCap.analysisIncomplete, true);

		// W16: Long IDs & many out-of-order/orphan diagnostics scaling & fallback cap
		const longDiags = Array.from({ length: 200 }, (_, k) => `{very_long_arrow_identifier_name_${k}_${"z".repeat(40)}}`).join("\n");
		const sW16Full = assertBounded(longDiags, undefined, "W16_full");
		assert.equal(sW16Full.diagnosticsReport.diagnostics.length, 200);
		const sW16Cap = assertBounded(longDiags, { stageWorkCaps: { relationshipDiagnostics: 25 } }, "W16_cap");
		assert.equal(sW16Cap.analysisIncomplete, true);
		assert.equal(sW16Cap.diagnosticsReport.diagnostics.length, 0);
		assert.equal(sW16Cap.tokens.length, 0);

		// W18: Public helpers analyzeDocumentArrowsFromTokens & analyzeDocumentArrows fail closed on incomplete/uncertain input
		const w18Doc = "{a1|#1e90ff}A {a1}B {orph}";
		const w18Snap = analyzeDocumentSnapshot(w18Doc);
		const fromTok = analyzeDocumentArrowsFromTokens(w18Snap.tokens, w18Doc, w18Snap.blockInfo);
		assert.deepEqual(
			fromTok.diagnostics.map((d) => d.id),
			w18Snap.diagnosticsReport.diagnostics.map((d) => d.id)
		);
		const fullHelper = analyzeDocumentArrows(w18Doc);
		assert.deepEqual(fullHelper.diagnostics.map((d) => d.id), w18Snap.diagnosticsReport.diagnostics.map((d) => d.id));

		// W26: All 8 mutation builders honor caller precomputedSnapshot (valid accepts, incomplete/uncertain fails closed)
		const bDoc = "{a1|#1e90ff|box}Src{/a1}->{a1|box}D1{/a1}->{a1|box}D2{/a1} plain {o1} {ub|#1e90ff|box}U";
		const bSnap = analyzeDocumentSnapshot(bDoc);
		const bInc = { ...bSnap, inventoryComplete: false };
		const bUnc = { ...bSnap, uncertainArrowIds: new Set(["a1", "o1", "ub"]) };
		const plainSpan = spanOf(bDoc, "plain");
		assert.ok(buildEditArrowChanges(bDoc, "a1", { identifier: "a2", color: "#22c55e", type: "straight", isBox: true }, "a2", undefined, { precomputedSnapshot: bSnap }).length > 0);
		assert.equal(buildEditArrowChanges(bDoc, "a1", { identifier: "a2", color: "#22c55e", type: "straight", isBox: true }, "a2", undefined, { precomputedSnapshot: bInc }).length, 0);
		assert.ok(buildDeleteArrowChanges(bDoc, "a1", { precomputedSnapshot: bSnap }).length > 0);
		assert.equal(buildDeleteArrowChanges(bDoc, "a1", { precomputedSnapshot: bUnc }).length, 0);
		assert.equal(buildQuickInsertArrowChanges(bDoc, { role: "start", selectionFrom: plainSpan.from, selectionTo: plainSpan.to, arrowId: "q1", precomputedSnapshot: bSnap }).ok, true);
		assert.equal(buildQuickInsertArrowChanges(bDoc, { role: "start", selectionFrom: plainSpan.from, selectionTo: plainSpan.to, arrowId: "q1", precomputedSnapshot: bInc }).ok, false);
		assert.equal(quickModal && ops.buildInsertMatchingEndChanges(bDoc, { selectionFrom: plainSpan.from, selectionTo: plainSpan.to, preferredArrowId: "a1", precomputedSnapshot: bSnap }).ok, true);
		assert.equal(ops.buildInsertMatchingEndChanges(bDoc, { selectionFrom: plainSpan.from, selectionTo: plainSpan.to, preferredArrowId: "a1", precomputedSnapshot: bInc }).ok, false);
		assert.equal(buildConnectArrowChanges(bDoc, { source: { from: plainSpan.from, to: plainSpan.from + 2 }, target: { from: plainSpan.from + 3, to: plainSpan.to }, style: { color: "#1e90ff", arrowType: "margin" } }, { precomputedSnapshot: bSnap }).ok, true);
		assert.equal(buildConnectArrowChanges(bDoc, { source: { from: plainSpan.from, to: plainSpan.from + 2 }, target: { from: plainSpan.from + 3, to: plainSpan.to }, style: { color: "#1e90ff", arrowType: "margin" } }, { precomputedSnapshot: bInc }).ok, false);
		const branchRef = resolveGroupBranchRefs(bDoc, "a1", "b.md", 1, { tokens: bSnap.tokens, blockInfo: bSnap.blockInfo, snapshot: bSnap }).branches[0];
		assert.equal(buildReconnectArrowChanges(bDoc, { arrowId: "a1", role: "target", relocatedOpen: branchRef.endOpen, relocatedClose: branchRef.endClose, newFrom: plainSpan.from, newTo: plainSpan.to, precomputedSnapshot: bSnap }).ok, true);
		assert.equal(buildReconnectArrowChanges(bDoc, { arrowId: "a1", role: "target", relocatedOpen: branchRef.endOpen, relocatedClose: branchRef.endClose, newFrom: plainSpan.from, newTo: plainSpan.to, precomputedSnapshot: bUnc }).ok, false);
		assert.equal(buildDeleteBranchChanges(bDoc, branchRef, bSnap).ok, true);
		assert.equal(buildDeleteBranchChanges(bDoc, branchRef, bUnc).ok, false);
		const oTok = bSnap.tokens.find((t) => t.raw === "{o1}");
		assert.equal(buildGuidedRepairChanges(bDoc, { kind: "remove-orphan-end", arrowId: "o1", token: { from: oTok.from, to: oTok.to, raw: oTok.raw } }, bSnap).ok, true);
		assert.equal(buildGuidedRepairChanges(bDoc, { kind: "remove-orphan-end", arrowId: "o1", token: { from: oTok.from, to: oTok.to, raw: oTok.raw } }, bUnc).ok, false);

		// W29: Pure SVG geometry helpers run read-only without scanner/DOM mutations (mounted <=50ms UI remains UNKNOWN)
		const trackMap = svgGen.assignMarginTracks(
			[
				{ key: "k1", minY: 10, maxY: 80 },
				{ key: "k2", minY: 20, maxY: 100 }
			],
			80
		);
		assert.equal(trackMap.size, 2);
		const marginPath = svgGen.buildMarginArrowPath({ x: 100, y: 20 }, { x: 100, y: 120 }, { minSafeX: 40, track: 0, startOffscreen: 0, endOffscreen: 0 });
		assert.ok(marginPath && typeof marginPath.d === "string" && marginPath.d.startsWith("M "));
	});

	test("TC04-P1-PARSER-EQUIV, TC04-P2-BOUNDED-MASK & TC04-P3-BUDGET-COALESCE: Differential equivalence, bounded masking, and budget invariants", async () => {
		const utilsMod = await loadTsModule("src/utils.ts");
		const cases = [
			"",
			"/",
			"//",
			"///x",
			"|opt",
			"/|opt",
			"   ",
			"   |box|#1e90ff",
			"/   ",
			"a1",
			"/a1",
			"a1|margin|#1e90ff",
			"/a1|box|#1e90ff|track=0|label=Hello|arrow=double|dash",
			"ไทย_arrow_๑|box|horizontal",
			"🚀✨|margin|opacity=0.5",
			"/🚀|no-arrow",
			"//esc/id|opt1|opt2",
			"id with spaces|box",
			"\t|box",
			"alpha\u0000beta|pipe"
		];
		const oracleId = (inner) => {
			const id = utilsMod.arrowSourceToArrowIdentifierData(inner).identifier;
			return id && id.trim() ? id : "";
		};
		for (const inner of cases) {
			assert.equal(ops.extractConservativeArrowIdentifier(inner, 0, inner.length), oracleId(inner));
			const padded = `PREFIX|IGNORE${inner}|OUTSIDE_PIPE`;
			assert.equal(
				ops.extractConservativeArrowIdentifier(padded, 13, 13 + inner.length),
				oracleId(inner),
				`Boundary-leak check failed for ${JSON.stringify(inner)}`
			);
		}
		// Seeded differential fuzz (1,000 strings)
		let seed = 0x5f3759df;
		const nextRand = () => {
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
			return seed;
		};
		const alphabet = ["a", "1", "/", "|", " ", "\t", "#", "=", ",", "ก", "ไ", "🚀", "_", "-"];
		for (let trial = 0; trial < 1000; trial++) {
			const len = nextRand() % 32;
			let inner = "";
			for (let k = 0; k < len; k++) {
				inner += alphabet[nextRand() % alphabet.length];
			}
			const got = ops.extractConservativeArrowIdentifier(inner, 0, inner.length);
			const exp = oracleId(inner);
			assert.equal(got, exp, `Fuzz divergence on trial=${trial} inner=${JSON.stringify(inner)}`);
		}

		// TC04-P2-BOUNDED-MASK: >256-char single-line & multi-CR/CRLF/LF masked blocks + Thai/Emoji offsets
		const longPad = "X".repeat(310);
		const p2Doc = [
			"Intro กข🚀 {ok1|#1e90ff}Start1 {ok1}End1\r",
			`\`${longPad}\nstill code {fake1}\rstandalone cr {fake2}\`\r\n`,
			"```\r\n",
			"code line\r",
			"```\r",
			"{ok2|#22c55e|box}ไทย{/ok2}->{ok2|box}End2{/ok2}"
		].join("");
		const p2Snap = analyzeDocumentSnapshot(p2Doc);
		assert.equal(p2Snap.blockInfo.masked.length, p2Doc.length);
		assert.equal(p2Snap.analysisIncomplete, false);
		assert.equal(p2Snap.inventoryComplete, true);
		for (let idx = 0; idx < p2Doc.length; idx++) {
			if (p2Doc[idx] === "\n" || p2Doc[idx] === "\r") {
				assert.equal(p2Snap.blockInfo.masked[idx], p2Doc[idx]);
			}
		}
		assert.deepEqual(
			Array.from(new Set(p2Snap.tokens.map((t) => t.data.identifier))),
			["ok1", "ok2"]
		);
		// Single-chunk zero-exclusion path produces exact masked === docText identity
		const plainOnly = "Plain line 1 {a|#1e90ff}S {a}E\nLine 2 กข🚀";
		const plainSnap = analyzeDocumentSnapshot(plainOnly);
		assert.equal(plainSnap.blockInfo.masked, plainOnly);
		assert.equal(plainSnap.excludedRanges.length, 0);

		// TC04-P3-BUDGET-COALESCE: Tiny budgets, zero budget, and stageWorkCaps preserve fail-closed behavior
		for (const budgetOverride of [0, 1, 16, 120, 400]) {
			const incSnap = analyzeDocumentSnapshot(p2Doc, { workBudgetOverride: budgetOverride });
			assert.ok(incSnap.work.total <= incSnap.work.limit);
			assert.equal(incSnap.analysisIncomplete, true);
			assert.equal(incSnap.tokens.length, 0);
		}
		const cappedSnap = analyzeDocumentSnapshot(p2Doc, { stageWorkCaps: { grammar: 15.9 } });
		assert.ok(cappedSnap.work.stages.grammar <= 15);
		assert.equal(cappedSnap.analysisIncomplete, true);
		assert.equal(cappedSnap.work.exhaustedStage, "grammar");
	});
});

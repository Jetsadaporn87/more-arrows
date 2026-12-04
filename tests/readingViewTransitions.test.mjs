import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { loadTsModule } from "./helpers/loadTsModule.mjs";

const {
	ReadingViewDocumentState,
	parseDocArrowMeta
} = await loadTsModule("src/readingViewArrows.ts");

function makeCachedAnchor(y, color = "#1e90ff") {
	return {
		startArrowData: { identifier: "a1", arrowSource: `a1|${color}`, isStart: true, opacity: 1, color },
		startRect: { left: 10, top: y, right: 20, bottom: y + 10, width: 10, height: 10 },
		startBlockLeft: 10,
		ends: [
			{
				arrowData: { identifier: "a1", arrowSource: "a1", isStart: false, opacity: 1 },
				rect: { left: 10, top: y + 100, right: 20, bottom: y + 110, width: 10, height: 10 },
				blockLeft: 10
			}
		]
	};
}

describe("ReadingViewDocumentState — cross-note ghost arrow prevention", () => {
	test("note with arrows -> note without arrows clears cache and blocks stale DOM repopulation", () => {
		const state = new ReadingViewDocumentState();
		const noteA = [
			"Start {diag1|#ef4444|diagonal} ... {diag1}",
			"Box {box1|#1e90ff|straight,box}A{/box1} ... {box1|box}B{/box1}",
			"Multi {multi2|#22c55e} ... {multi2} ... {multi2}"
		].join("\n");
		const noteB = "# OAuth คืออะไร\n\nPlain text note with no arrows at all.";

		// 1. Open Note A and populate cache
		state.syncDocument("MoreArrows-Baseline-Test.md", true);
		state.updateDocMeta(noteA);
		assert.deepEqual(Array.from(state.docArrowMeta.keys()), ["diag1", "box1", "multi2"]);
		state.anchorCache.set("diag1", makeCachedAnchor(100));
		state.anchorCache.set("box1", makeCachedAnchor(200));
		state.anchorCache.set("multi2", makeCachedAnchor(300));
		assert.deepEqual(
			state.getRenderableArrowIds(["diag1", "box1", "multi2"]).sort(),
			["box1", "diag1", "multi2"]
		);

		// 2. Navigate to Note B (file-open fires before DOM swap)
		const changed = state.syncDocument("OAuth คืออะไร.md", false);
		assert.equal(changed, true);
		assert.equal(state.anchorCache.size, 0);
		assert.equal(state.awaitingFreshDom, true);

		// Early RAF sees Note B metadata (0 arrows) while stale Note A DOM is still attached
		state.updateDocMeta(noteB);
		assert.equal(state.docArrowMeta.size, 0);
		assert.deepEqual(state.getRenderableArrowIds(["diag1", "box1", "multi2"]), []);
		assert.equal(state.anchorCache.size, 0);

		// 3. Even after DOM updates (awaitingFreshDom becomes false), Note A IDs cannot render
		state.markDomUpdated();
		assert.deepEqual(state.getRenderableArrowIds(["diag1", "box1", "multi2"]), []);
		assert.deepEqual(state.getRenderableArrowIds([]), []);
		assert.equal(state.anchorCache.size, 0);
	});

	test("note with arrows -> another note with different arrows renders only current-note arrows", () => {
		const state = new ReadingViewDocumentState();
		const noteA = "A {diag1|#ef4444|diagonal} -> {diag1} and {str1|#1e90ff|straight} -> {str1}";
		const noteB = "B {b1|#22c55e} -> {b1}";

		state.syncDocument("NoteA.md", true);
		state.updateDocMeta(noteA);
		state.anchorCache.set("diag1", makeCachedAnchor(50));
		state.anchorCache.set("str1", makeCachedAnchor(150));

		// Switch to Note B
		assert.equal(state.syncDocument("NoteB.md", false), true);
		state.updateDocMeta(noteB);

		// Early RAF before DOM swap must not render or cache Note A IDs
		assert.deepEqual(state.getRenderableArrowIds(["diag1", "str1"]), []);

		// Fresh DOM for Note B arrives
		state.syncDocument("NoteB.md", true);
		assert.equal(state.awaitingFreshDom, false);
		assert.deepEqual(state.getRenderableArrowIds(["diag1", "b1"]), ["b1"]);
	});

	test("different notes containing identical arrow IDs do not share cached coordinates across documents", () => {
		const state = new ReadingViewDocumentState();
		const noteA = "Note A {a1|#ef4444} -> {a1}";
		const noteB = "Note B {a1|#1e90ff} -> {a1}";

		state.syncDocument("NoteA.md", true);
		state.updateDocMeta(noteA);
		state.anchorCache.set("a1", makeCachedAnchor(120, "#ef4444"));

		// Switch to Note B (same arrow ID `a1`, different document)
		assert.equal(state.syncDocument("NoteB.md", false), true);
		assert.equal(state.anchorCache.has("a1"), false);
		assert.equal(state.awaitingFreshDom, true);

		// Early RAF before DOM swap must not read Note A's stale `a1` DOM into Note B
		state.updateDocMeta(noteB);
		assert.deepEqual(state.getRenderableArrowIds(["a1"]), []);

		// Once Note B's fresh DOM arrives, `a1` renders cleanly for Note B with Note B's metadata
		state.markDomUpdated();
		assert.deepEqual(state.getRenderableArrowIds(["a1"]), ["a1"]);
		assert.equal(state.docArrowMeta.get("a1")?.start.color, "#1e90ff");
	});

	test("rapid A -> B -> A navigation invalidates stale async callbacks from earlier generations", () => {
		const state = new ReadingViewDocumentState();

		state.syncDocument("A.md", true);
		const genA1 = state.generation;
		assert.equal(state.isAsyncCallbackValid(genA1, "A.md"), true);

		state.syncDocument("B.md", false);
		const genB = state.generation;
		assert.equal(state.isAsyncCallbackValid(genA1, "A.md"), false);
		assert.equal(state.isAsyncCallbackValid(genB, "B.md"), true);

		// Rapid return to A.md must still reject stale callbacks captured during the first visit to A.md
		state.syncDocument("A.md", false);
		const genA2 = state.generation;
		assert.notEqual(genA2, genA1);
		assert.equal(state.isAsyncCallbackValid(genA1, "A.md"), false);
		assert.equal(state.isAsyncCallbackValid(genB, "B.md"), false);
		assert.equal(state.isAsyncCallbackValid(genA2, "A.md"), true);
	});

	test("same-note viewport virtualization preserves anchorCache while same-note arrow deletion prunes it", () => {
		const state = new ReadingViewDocumentState();
		const noteV1 = "Top {long1|#1e90ff} ... {long1}\nBottom {keep1|#22c55e} ... {keep1}";

		state.syncDocument("LongNote.md", true);
		state.updateDocMeta(noteV1);
		state.anchorCache.set("long1", makeCachedAnchor(20));
		state.anchorCache.set("keep1", makeCachedAnchor(900));

		// Simulate scrolling down: `long1` is virtualized out of DOM, `keep1` is in DOM, same document
		assert.equal(state.syncDocument("LongNote.md", false), false);
		state.updateDocMeta(noteV1);
		assert.deepEqual(state.getRenderableArrowIds(["keep1"]).sort(), ["keep1", "long1"]);
		assert.equal(state.anchorCache.has("long1"), true);

		// Simulate editing the note to delete `long1`: cache prunes `long1` while preserving `keep1`
		const noteV2 = "Top plain text\nBottom {keep1|#22c55e} ... {keep1}";
		state.updateDocMeta(noteV2);
		assert.equal(state.anchorCache.has("long1"), false);
		assert.equal(state.anchorCache.has("keep1"), true);
		assert.deepEqual(state.getRenderableArrowIds(["keep1"]), ["keep1"]);
	});

	test("multiple Reading View leaves maintain isolated document state and caches", () => {
		const leaf1 = new ReadingViewDocumentState();
		const leaf2 = new ReadingViewDocumentState();

		const noteA = "A {a1|#ef4444} -> {a1}";
		const noteB = "B {b1|#1e90ff} -> {b1}";
		const noteC = "Plain note C";

		leaf1.syncDocument("NoteA.md", true);
		leaf1.updateDocMeta(noteA);
		leaf1.anchorCache.set("a1", makeCachedAnchor(40));

		leaf2.syncDocument("NoteB.md", true);
		leaf2.updateDocMeta(noteB);
		leaf2.anchorCache.set("b1", makeCachedAnchor(80));

		// Switch Leaf 1 from Note A -> Note C; Leaf 2 must stay completely untouched
		assert.equal(leaf1.syncDocument("NoteC.md", false), true);
		leaf1.updateDocMeta(noteC);
		assert.deepEqual(leaf1.getRenderableArrowIds(["a1"]), []);
		assert.equal(leaf1.anchorCache.size, 0);

		assert.equal(leaf2.documentId, "NoteB.md");
		assert.equal(leaf2.anchorCache.has("b1"), true);
		assert.deepEqual(leaf2.getRenderableArrowIds([]), ["b1"]);
		assert.deepEqual(Array.from(parseDocArrowMeta(noteB).keys()), ["b1"]);
	});
});

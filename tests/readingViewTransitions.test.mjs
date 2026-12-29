import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { loadTsModule } from "./helpers/loadTsModule.mjs";

const {
	ReadingViewDocumentState,
	ReadingViewInstance,
	parseDocArrowMeta
} = await loadTsModule("src/readingViewArrows.ts");
const { analyzeDocumentSnapshot } = await loadTsModule("src/arrowDocumentOps.ts");
const { DEFAULT_SETTINGS } = await loadTsModule("src/settings.ts");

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

describe("ReadingViewInstance — P1-01/P1-02 logical box & fold parity", () => {
	test("renders unified visual-line SVG boxes avoiding checkboxes and suppresses folded endpoints", () => {
		const prev = {
			HTMLElement: globalThis.HTMLElement,
			Element: globalThis.Element,
			document: globalThis.document,
			window: globalThis.window,
			requestAnimationFrame: globalThis.requestAnimationFrame,
			cancelAnimationFrame: globalThis.cancelAnimationFrame
		};

		const makeRect = (left, top, width, height) => ({
			left,
			top,
			width,
			height,
			right: left + width,
			bottom: top + height
		});

		class RvSimNode {
			constructor(tag, attrs = {}, cls = "") {
				this.tagName = tag.toUpperCase();
				this._cls = new Set(cls.split(/\s+/).filter(Boolean));
				this.attrs = { ...attrs };
				this.dataset = {};
				this.children = [];
				this.parentElement = null;
				this.style = {
					setProperty() {},
					removeProperty() {}
				};
				this.rect = makeRect(0, 0, 10, 10);
				this.clientRects = null;
				this.textContent = "";
				this.scrollHeight = 600;
				this.scrollLeft = 0;
				this.scrollTop = 0;
				this.clientHeight = 500;
				this.classList = {
					add: (...c) => c.forEach((x) => this._cls.add(x)),
					remove: (...c) => c.forEach((x) => this._cls.delete(x)),
					contains: (x) => this._cls.has(x)
				};
			}
			get className() {
				return Array.from(this._cls).join(" ");
			}
			get isConnected() {
				return true;
			}
			appendChild(c) {
				c.parentElement = this;
				this.children.push(c);
				return c;
			}
			replaceChildren() {
				this.children = [];
			}
			remove() {
				if (this.parentElement) {
					this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
					this.parentElement = null;
				}
			}
			setAttribute(k, v) {
				this.attrs[k] = String(v);
			}
			removeAttribute(k) {
				delete this.attrs[k];
			}
			getAttribute(k) {
				return k in this.attrs ? this.attrs[k] : null;
			}
			addEventListener() {}
			removeEventListener() {}
			contains(target) {
				return this === target || this.children.some((c) => c.contains(target));
			}
			getBoundingClientRect() {
				return this.rect;
			}
			getClientRects() {
				return this.clientRects ?? [this.rect];
			}
			matches(selector) {
				const parts = selector.split(",").map((s) => s.trim().toLowerCase());
				return parts.includes(this.tagName.toLowerCase());
			}
			closest(selector) {
				const selectors = selector.split(",").map((s) => s.trim());
				let cur = this;
				while (cur) {
					for (const s of selectors) {
						const [tagPart, clsPart] = s.split(".");
						const tagMatch = !tagPart || cur.tagName.toLowerCase() === tagPart.toLowerCase();
						const clsMatch = !clsPart || cur._cls.has(clsPart);
						if (tagMatch && clsMatch) return cur;
					}
					cur = cur.parentElement;
				}
				return null;
			}
			querySelector(sel) {
				return this.querySelectorAll(sel)[0] ?? null;
			}
			querySelectorAll(sel) {
				const parts = sel.split(",").map((s) => s.trim());
				const out = [];
				const matchesOne = (node, rawSel) => {
					if (rawSel.startsWith(".")) {
						return node._cls.has(rawSel.slice(1));
					}
					if (rawSel.includes(".")) {
						const [tag, cls] = rawSel.split(".");
						return node.tagName.toLowerCase() === tag.toLowerCase() && node._cls.has(cls);
					}
					if (rawSel.startsWith("input[type='checkbox']")) {
						return node.tagName === "INPUT" && node.attrs.type === "checkbox";
					}
					return node.tagName.toLowerCase() === rawSel.toLowerCase();
				};
				const walk = (n) => {
					for (const c of n.children) {
						if (parts.some((p) => matchesOne(c, p))) out.push(c);
						walk(c);
					}
				};
				walk(this);
				return out;
			}
		}

		globalThis.HTMLElement = RvSimNode;
		globalThis.Element = RvSimNode;
		globalThis.document = {
			createElementNS: (_ns, tag) => new RvSimNode(tag)
		};
		globalThis.window = {
			getComputedStyle: () => ({ paddingLeft: "0", paddingRight: "0" }),
			setTimeout: () => 1,
			clearTimeout() {}
		};
		let scheduled = [];
		globalThis.requestAnimationFrame = (cb) => {
			scheduled.push(cb);
			return scheduled.length;
		};
		globalThis.cancelAnimationFrame = () => {};

		try {
			const previewView = new RvSimNode("div", {}, "markdown-preview-view");
			previewView.rect = makeRect(0, 0, 700, 600);
			const sizer = new RvSimNode("div", {}, "markdown-preview-sizer");
			sizer.rect = makeRect(0, 0, 700, 600);
			previewView.appendChild(sizer);

			const section = new RvSimNode("div", {}, "markdown-preview-section");
			section.rect = makeRect(20, 0, 660, 600);
			sizer.appendChild(section);

			const taskLi = new RvSimNode("li", {}, "task-list-item");
			taskLi.rect = makeRect(20, 100, 600, 48);
			section.appendChild(taskLi);

			const checkbox = new RvSimNode("input", { type: "checkbox" }, "task-list-item-checkbox");
			checkbox.rect = makeRect(22, 102, 16, 16);
			taskLi.appendChild(checkbox);

			// Single RV box element containing mixed plain/bold text wrapped across 2 visual lines
			const startBox = new RvSimNode("span", {}, "more-arrows-rv-box");
			startBox.dataset.maSource = "b1|#1e90ff|straight,box";
			startBox.clientRects = [
				makeRect(39, 100, 80, 18),
				makeRect(119, 99, 60, 20),
				makeRect(179, 100, 70, 18),
				makeRect(24, 126, 130, 18)
			];
			startBox.rect = makeRect(24, 99, 225, 45);
			taskLi.appendChild(startBox);

			const endP = new RvSimNode("p");
			endP.rect = makeRect(20, 220, 600, 24);
			section.appendChild(endP);

			const endDot = new RvSimNode("span", {}, "more-arrows-rv-token");
			endDot.dataset.maSource = "b1";
			endDot.rect = makeRect(160, 222, 10, 18);
			endP.appendChild(endDot);

			let docText = "{b1|#1e90ff|straight,box}Mixed **Bold** Wrapped{/b1}\n\nTarget {b1}";
			const rv = new ReadingViewInstance(
				previewView,
				() => ({ ...DEFAULT_SETTINGS }),
				undefined,
				() => ({ documentId: "Test.md", docText })
			);

			rv.scheduleRender();
			while (scheduled.length > 0) {
				const cbs = scheduled.splice(0, scheduled.length);
				cbs.forEach((cb) => cb());
			}

			const svg = previewView.querySelector(".more-arrows-svg");
			const boxes = svg.querySelectorAll(".more-arrows-box");
			// 4 inline fragments across 2 visual lines -> exactly 2 unified SVG boxes
			assert.equal(boxes.length, 2);
			// Line 1 box must clamp away from checkbox (checkbox right=38 + 2 = 40)
			assert.ok(Number(boxes[0].attrs.x) >= 40, `Expected line 1 box left >= 40, got ${boxes[0].attrs.x}`);
			// Line 2 box keeps natural indent left (24 - 2.5 = 21.5)
			assert.equal(Number(boxes[1].attrs.x), 21.5);
			assert.equal(svg.querySelectorAll(".more-arrows-path").length, 1);
			assert.equal(svg.querySelectorAll(".more-arrows-path")[0].attrs["data-arrow-branch"], "0");
			assert.equal(endDot.attrs["data-arrow-role"], "end");
			assert.equal(endDot.attrs["data-arrow-branch"], "0");

			// D01: Tap/click on Reading View dot dispatches more-arrows-dot-select unless altKey is pressed
			const dotEvents = [];
			const prevCustomEvent = globalThis.CustomEvent;
			globalThis.CustomEvent = class {
				constructor(type, init) {
					this.type = type;
					this.detail = init?.detail;
					this.cancelable = Boolean(init?.cancelable);
					this.defaultPrevented = false;
				}
				preventDefault() {
					this.defaultPrevented = true;
				}
			};
			endDot.dispatchEvent = (ev) => {
				dotEvents.push(ev);
				ev.preventDefault();
			};
			endDot.scrollIntoView = () => {};
			endDot.onclick({ altKey: false, clientX: 50, clientY: 60, preventDefault() {}, stopPropagation() {} });
			assert.equal(dotEvents.length, 0);

			previewView.classList.add("more-arrows-connection-mode");
			endDot.onclick({ altKey: false, clientX: 50, clientY: 60, preventDefault() {}, stopPropagation() {} });
			assert.equal(dotEvents.length, 1);
			assert.equal(dotEvents[0].type, "more-arrows-dot-select");
			assert.equal(dotEvents[0].detail.arrowId, "b1");
			assert.equal(dotEvents[0].detail.branchOrdinal, 0);

			rv.setExternalSelection("b1");
			assert.equal(svg.classList.contains("has-active-focus"), true);
			rv.setExternalSelection(null);
			assert.equal(svg.classList.contains("has-active-focus"), false);

			globalThis.CustomEvent = prevCustomEvent;

			// Folded end (0x0 rect in DOM) must suppress arrow path and start boxes
			endDot.rect = makeRect(0, 0, 0, 0);
			endDot.clientRects = [makeRect(0, 0, 0, 0)];
			rv.scheduleRender();
			while (scheduled.length > 0) {
				const cbs = scheduled.splice(0, scheduled.length);
				cbs.forEach((cb) => cb());
			}
			assert.equal(svg.querySelectorAll(".more-arrows-box").length, 0);
			assert.equal(svg.querySelectorAll(".more-arrows-path").length, 0);

			// QA-11: folded branch 0 must not compact its siblings or leave a ghost.
			docText += "\n\nSecond {b1}\n\nThird {b1}";
			for (const top of [270,320]) {
				const sibling = new RvSimNode("span", {}, "more-arrows-rv-token");
				sibling.dataset.maSource = "b1";
				sibling.rect = makeRect(160, top, 10, 18);
				endP.appendChild(sibling);
			}
			rv.scheduleRender();
			while (scheduled.length) scheduled.splice(0).forEach(cb => cb());
			const indices = svg.querySelectorAll(".more-arrows-path").map(p => p.attrs["data-arrow-branch"]);
			assert.deepEqual(indices.sort(), ["1","2"]);

			rv.destroy();
		} finally {
			globalThis.HTMLElement = prev.HTMLElement;
			globalThis.Element = prev.Element;
			globalThis.document = prev.document;
			globalThis.window = prev.window;
			globalThis.requestAnimationFrame = prev.requestAnimationFrame;
			globalThis.cancelAnimationFrame = prev.cancelAnimationFrame;
		}
	});

	test("TC03-W20-RV-SNAPSHOT: reuses precomputed snapshot in parseDocArrowMeta/updateDocMeta and fails closed on incomplete analysis or unavailable section metadata", () => {
		const doc = "Safe {rv1|#1e90ff}Src{/rv1} -> {rv1}Dst{/rv1} and Price $a, {ambFake} and code `5$`";
		const snap = analyzeDocumentSnapshot(doc);
		assert.equal(snap.analysisIncomplete, false);

		// Differential proof that parseDocArrowMeta consumes passed snapshot directly without re-scanning doc:
		// Strip rv1 from a cloned snapshot; if parseDocArrowMeta re-scanned `doc`, rv1 would still appear.
		const filteredSnap = { ...snap, diagnosticsReport: { ...snap.diagnosticsReport, groups: [] } };
		assert.equal(parseDocArrowMeta(doc, snap).has("rv1"), true);
		assert.equal(parseDocArrowMeta(doc, filteredSnap).size, 0);

		const rvState = new ReadingViewDocumentState();
		rvState.syncDocument("RVSnapshot.md", true);
		rvState.updateDocMeta(doc, snap);
		assert.equal(rvState.lastAnalysisIncomplete, false);
		assert.equal(rvState.docArrowMeta.has("rv1"), true);
		assert.equal(rvState.docArrowMeta.has("ambFake"), false);
		assert.deepEqual(rvState.getRenderableArrowIds(["rv1", "ambFake"]), ["rv1"]);

		// Fail closed on incomplete analysis: existing anchorCache clears and renderable IDs become empty
		rvState.anchorCache.set("rv1", makeCachedAnchor(50));
		rvState.clearCacheForSameDocument();
		const incSnap = { ...snap, analysisIncomplete: true, inventoryComplete: false, tokens: [], diagnosticsReport: { groups: [], diagnostics: [], tokenCount: 0 } };
		rvState.updateDocMeta(doc, incSnap);
		assert.equal(rvState.lastAnalysisIncomplete, true);
		assert.equal(rvState.docArrowMeta.size, 0);
		assert.equal(rvState.anchorCache.size, 0);
		assert.deepEqual(rvState.getRenderableArrowIds(["rv1"]), []);

		// Unavailable sectionInfo / raw non-authoritative source: docState never activates an arrow ID absent from docArrowMeta
		rvState.updateDocMeta("# Plain heading without valid source metadata\n", analyzeDocumentSnapshot("# Plain\n"));
		assert.deepEqual(rvState.getRenderableArrowIds(["ambFake", "rv1"]), []);
	});
});

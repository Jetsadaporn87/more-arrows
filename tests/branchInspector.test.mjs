import test from "node:test";
import assert from "node:assert/strict";
import { loadTsModule } from "./helpers/loadTsModule.mjs";
const { inspectorGroups, proposeBranchChange } = await loadTsModule("src/branchInspectorModel.ts");
const { analyzeDocumentSnapshot, applyTextChanges } = await loadTsModule("src/arrowDocumentOps.ts");
const { inspectorDisplay } = await loadTsModule("src/branchDisplay.ts");
const data = "Operating data {aa|#a855f7|diagonal}\n\n- Supply · 14 °C {aa}\n- Return · 25 °C {aa}";
const ideas = "{bb|#1e90ff|margin}แนวคิด\n\n- {bb}ลมจ่าย\n- {bb}ลมกลับ";
const box = "{cc|#a855f7|box}Hub{/cc} → {cc|box}A{/cc} + {cc|box}B{/cc}";
const inspect = (doc) => inspectorGroups(doc, analyzeDocumentSnapshot(doc));
const change = (doc, id, ordinal, idea) =>
	proposeBranchChange(doc, analyzeDocumentSnapshot(doc), id, ordinal, idea);

test("QA12: text and stable branch order on both sides, boxes, exclusions", () => {
	const doc = [data, ideas, box, "```\n" + ideas + "\n```"].join("\n\n");
	const groups = inspect(doc);
	assert.deepEqual(
		groups.map((g) => g.source.text),
		["Operating data", "แนวคิด", "Hub"]
	);
	assert.deepEqual(
		groups.map((g) => g.ends.map((e) => e.text)),
		[
			["Supply · 14 °C", "Return · 25 °C"],
			["ลมจ่าย", "ลมกลับ"],
			["A", "B"]
		]
	);
	assert.deepEqual(
		groups[0].ends.map((e) => [e.ordinal, e.line]),
		[
			[0, 2],
			[1, 3]
		]
	);
	assert.equal(groups[2].canAppend, false);
});

test("QA12: insert one point in the same orientation, preserving surrounding content", () => {
	for (const [group, id, suffix] of [
		[data, "aa", "- ทดสอบ {aa}"],
		[ideas, "bb", "- {bb}ทดสอบ"]
	]) {
		for (const nl of ["\n", "\r\n"]) {
			const doc = (group + "\n\n## Next\n" + box).replaceAll("\n", nl);
			const changes = change(doc, id, null, "ทดสอบ");
			assert.equal(changes?.length, 1);
			assert.equal(
				applyTextChanges(doc, changes),
				doc.replace(nl + nl + "##", nl + suffix + nl + nl + "##")
			);
			assert.equal(inspect(applyTextChanges(doc, changes))[0].ends.length, 3);
		}
	}
});

test("QA12: no tag injection, multiline, box, orphan, duplicate or unsafe list edits", () => {
	for (const bad of ["", "x\n- y", "{bb}", "**bold**", "[link]", "<span>", "x".repeat(121)]) {
		assert.equal(change(ideas, "bb", null, bad), null);
	}
	for (const doc of [
		ideas + "\n    - child",
		ideas.replace("- {bb}ลมกลับ", "  - {bb}ลมกลับ"),
		ideas + "\n" + ideas,
		"- {bb}alone"
	]) {
		assert.equal(change(doc, "bb", null, "a"), null);
	}
	assert.equal(change(box, "cc", null, "a"), null);
	assert.equal(inspect(ideas + "\n" + ideas).length, 0);
});

test("QA12: detach only selected markers, never delete the last branch or its text", () => {
	for (const [doc, id, expected] of [
		[ideas, "bb", ideas.replace("{bb}ลมกลับ", "ลมกลับ")],
		[box, "cc", box.replace("{cc|box}B{/cc}", "B")]
	]) {
		assert.equal(applyTextChanges(doc, change(doc, id, 1)), expected);
		assert.equal(change(expected, id, 0), null);
		assert.equal(change(doc, id, 9), null);
		assert.equal(change(doc, id, null), null);
	}
});

test("QA12: display settings stay in the target pane and preserve box geometry", () => {
	const base = Object.freeze({ sharedBranchRouting: true, diagonalArrowStyle: "fluid" });
	const display = (style, side) =>
		inspectorDisplay({ closest: () => ({ dataset: { maPreview: style, maSide: side } }) }, base);
	assert.equal(display("separate").config.sharedBranchRouting, false);
	assert.equal(display("shared", "left").type("diagonal", true, false), "margin");
	assert.equal(display("shared", "right").type("margin", true, false), "diagonal");
	assert.equal(display("arc").config.diagonalArrowStyle, "arc");
	assert.equal(display("arc").type("margin", true, true), "margin");
	assert.equal(display("arc").type("margin", false, false), "margin");
	assert.equal(inspectorDisplay({ closest: () => null }, base).config, base);
});

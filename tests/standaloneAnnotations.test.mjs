import test from "node:test";
import assert from "node:assert/strict";
import { loadTsModule } from "./helpers/loadTsModule.mjs";
const { planAnnotation, readAnnotations } = await loadTsModule("src/standaloneAnnotations.ts");
const { analyzeDocumentSnapshot } = await loadTsModule("src/arrowDocumentOps.ts");

function apply(text, kind, selection = text) {
	const from = text.indexOf(selection);
	const plan = planAnnotation(text, from, from + selection.length, kind);
	assert.ok(plan, "selection accepted");
	return text.slice(0, plan.from) + plan.insert + text.slice(plan.to);
}
test("MA-A01 standalone box toggles exactly, with no orphan or arrow ID", () => {
	const box = apply("ต้นทาง ไทย 🚀 ท้าย", "box", "ไทย 🚀");
	assert.equal(analyzeDocumentSnapshot(box).tokens.length, 0);
	assert.equal(readAnnotations(box).length, 1);
	assert.equal(apply(box, "box", "ไทย 🚀"), "ต้นทาง ไทย 🚀 ท้าย");
});
test("MA-A02 contiguous multiline brace round trips without rewriting surrounding text", () => {
	const text = "Supply Air\nReturn Air\nFan";
	const brace = apply(text, "brace");
	assert.equal(apply(brace, "brace", text), text);
	assert.equal(apply(brace, "brace"), text);
});
test("MA-A03 unsupported selections are never rewritten", () => {
	for (const s of ["", "  ", "a\n\nb", "{a1}", "a < b", "a\n- b", "x\n# heading", "a\nb\n\nc"]) {
		assert.equal(planAnnotation(s, 0, s.length, "brace"), null, s);
	}
	for (const s of ["\u0060code\u0060", "$code$", "~~~\ncode\n~~~"]) {
		const p = s.indexOf("code");
		assert.equal(planAnnotation(s, p, p+4, "box"), null);
	}
	assert.equal(planAnnotation("a\nb", 0, 3, "box"), null);
});
test("MA-A05 reject links, split emoji, and Markdown block markers", () => {
	assert.equal(planAnnotation("[alpha](url)", 1, 6, "box"), null);
	assert.equal(planAnnotation("🚀", 0, 1, "box"), null);
	assert.equal(planAnnotation("# Name", 0, 6, "box"), null);
});

test("MA-A04 reject partial or nested wrapper changes and code examples", () => {
	const box = apply("Alpha", "box");
	const p = box.indexOf("Alpha");
	assert.equal(planAnnotation(box, p, p+2, "brace"), null);
	assert.equal(readAnnotations("\u0060" + box + "\u0060").length, 0);
	assert.equal(apply(box, "brace", "Alpha"), apply("Alpha", "brace"));
});

const { planBraceLabel } = await loadTsModule("src/standaloneAnnotations.ts");
const group = apply("Damper\nAirflow", "brace");
function labelResult(doc, value, pos = doc.indexOf("<span")) {
	const changes = planBraceLabel(doc,pos,value);
	assert.ok(changes);
	return changes.slice().reverse().reduce((s,c)=>s.slice(0,c.from)+c.insert+s.slice(c.to),doc);
}
test("BL01 label stays readable, editable and removable",()=>{
	const doc=labelResult(group,"ค่าที่พบ 🚀");
	assert.equal(doc,group+'<span class="ma-brace-label">ค่าที่พบ 🚀</span>');
	assert.equal(labelResult(labelResult(doc,"New"),""),group);
	assert.equal(planAnnotation(doc,0,group.length,"brace"),null);
});
test("BL02 move before and after same brace preserves surrounding text",()=>{
	const labeled=labelResult(group,"Flow");
	assert.equal(labelResult("Flow\n"+group,{from:0,to:4}),"\n"+labeled);
	assert.equal(labelResult(group+"\nFlow",{from:group.length+1,to:group.length+5}),labeled+"\n");
});
test("BL03 reject overlaps, invalid targets and protected source text",()=>{
	assert.equal(planBraceLabel(group,1,"X"),null);
	assert.equal(planBraceLabel(group,0,"</span>"),null);
	assert.equal(planBraceLabel(group,0,{from:group.indexOf("Damper"),to:group.indexOf("Damper")+6}),null);
	for(const s of ["{x}Flow","[Flow](url)","`Flow`","<b>Flow</b>"]){
		const doc=group+"\n"+s, from=doc.indexOf("Flow");
		assert.equal(planBraceLabel(doc,0,{from,to:from+4}),null);
	}
});

function align(doc,side,input=null) {
	const edits = planBraceLabel(doc,doc.indexOf("<span"),input,side);
	assert.ok(edits);
	return edits.slice().reverse().reduce((s,c)=>s.slice(0,c.from)+c.insert+s.slice(c.to),doc);
}
test("BA01 center/right/left roundtrip, label edits retain alignment",()=>{
	const original=labelResult(group,"Test");
	const center=align(original,"center");
	assert.equal(readAnnotations(center)[0].align,"center");
	assert.equal(labelResult(center,"Next"),center.replace("Test","Next"));
	const right=align(center,"right");
	assert.equal(readAnnotations(right)[0].align,"right");
	assert.equal(align(right,"left"),original);
});
test("BA02 no label needed, move plus alignment in one plan",()=>{
	assert.equal(align(align(group,"right"),"left"),group);
	assert.equal(align("Test\n"+group,"center",{from:0,to:4}),"\n"+align(labelResult(group,"Test"),"center"));
	assert.equal(planBraceLabel("prefix "+group,7,null,"right"),null);
});

test("Safety 01: YAML values, delimiters, crossing ranges and unfinished headers", () => {
	for (const header of ["---\ntitle: hello\n---\n", "\uFEFF---\r\ntitle: hello\r\n---\r\n", "---\ntitle: hello\n...\n"]) {
		const doc = header + "Body\n" + group;
		for (const from of [header.indexOf("---"), header.indexOf("hello"),header.lastIndexOf("---")]) {
			for (const kind of ["box","brace"]) assert.equal(planAnnotation(doc,from,from+3,kind), null);
			assert.equal(planBraceLabel(doc,doc.indexOf("<span"),{from,to:from+3}), null);
		}
		assert.equal(planAnnotation(doc,header.length-4,header.length+4,"brace"), null);
		assert.ok(planAnnotation(doc,header.length,header.length+4,"box"));
	}
	assert.equal(planAnnotation("---\nhello",4,9,"box"),null);
	const embedded = "---\ntitle: " + group + "\n---\n";
	assert.equal(readAnnotations(embedded).length,0);
	assert.equal(planBraceLabel(embedded,embedded.indexOf("<span"),"Test"),null);
});

test("Safety 02: reject partial Markdown markers and protected contexts", () => {
	for (const [doc, selection] of [["# Title","#"],["- item","-"],["1. item","1"],["- [ ] Task","[ ]"],
		["Note **bold**","**bo"],["_italic_","ita"],["![[abc]]","!"],["[text](url)","url"],
		["| A | B |","A"],["> [!note] Test","Test"],["---","-"],["Heading\n===","="]]) {
		const from=doc.indexOf(selection);
		for (const kind of ["box","brace"]) assert.equal(planAnnotation(doc,from,from+selection.length,kind),null,doc);
	}
});

test("Safety 03: keep plain heading, list and checkbox text usable and reversible", () => {
	for (const prefix of ["# ","- ","1. ","- [ ] ","- [x] "]) {
		const doc = prefix + "Hello";
		assert.equal(apply(apply(doc,"box","Hello"),"box","Hello"),doc);
	}
	assert.equal(readAnnotations(apply(apply("One Two","box","One"),"box","Two")).length,2);
});

test("Safety 04: moving labels cannot remove markers or expose a list", () => {
	for (const line of ["Text\n---","Text\n===","Text\n- item","Text- item"]) {
		const doc = line + "\n" + group;
		assert.equal(planBraceLabel(doc,doc.indexOf("<span"),{from:0,to:line.startsWith("Text-")?4:line.length}),null);
	}
});

test("Safety 05: modal can reuse a captured analysis without changing the source", async () => {
	const {prepareBraceLabel}=await loadTsModule("src/standaloneAnnotations.ts");
	const doc="Flow\n"+group, prepared=prepareBraceLabel(doc,5);
	assert.ok(prepared.plan({from:0,to:4}));
	assert.deepEqual(prepared.plan("Test","right"),planBraceLabel(doc,5,"Test","right"));
});

test("Safety 06: existing labels remain editable, including literal underscores", () => {
	const labeled=labelResult(group,"VAV_mode");
	assert.equal(labelResult(labeled,""),group);
	assert.equal(planBraceLabel("> "+group,2,"New"),null);
});

test("Nested list: wrap only the selected words and preserve indentation on toggle", () => {
	const words = "Cohesion and Coherence";
	for (const indent of ["\t", "  "]) {
		for (const marker of ["- ", "- [ ] ", "1. "]) {
			const prefix = "- Top\n" + indent + "- Sub\n" + indent.repeat(2);
			const doc = prefix + marker + words + ": คำอธิบาย";
			for (const kind of ["box", "brace"]) {
				const wrapped = apply(doc, kind, words);
				assert.equal(wrapped, prefix + marker + '<span class="ma-note-' + kind + '">' + words + "</span>: คำอธิบาย");
				assert.equal(apply(wrapped, kind, words), doc);
				assert.equal(planAnnotation(doc, prefix.length, doc.indexOf(":"), kind), null);
			}
		}
	}
});

test("Nested list: indented code and fenced examples remain protected", () => {
	for (const doc of ["\t\t- Example", "    - Example", "~~~\n\t\t- Example\n~~~"]) {
		const start = doc.indexOf("Example");
		for (const kind of ["box", "brace"]) assert.equal(planAnnotation(doc,start,start+7,kind), null);
	}
});

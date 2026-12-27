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

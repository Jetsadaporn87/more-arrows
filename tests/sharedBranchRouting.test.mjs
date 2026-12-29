import test from "node:test";
import assert from "node:assert/strict";
import {loadTsModule} from "./helpers/loadTsModule.mjs";
const {buildSharedBranchPath} = await loadTsModule("src/svgPathGenerator.ts");
const {visibleBoxRouter} = await loadTsModule("src/visibleBoxRouting.ts");
const bounds = {left:0,top:0,minSafeX:5,maxSafeX:355,contentLeft:28,contentRight:332};
const rect = (left,top,width=10,height=12) => ({left,top,width,height,right:left+width,bottom:top+height});
const margin = y => ({kind:"margin",start:{x:20,y:40},end:{x:20,y},lane:9});
const fluid = y => ({kind:"fluid",start:rect(96,34),end:rect(160,y)});
const host = rows => ({ownerDocument:{
	createRange:()=>({selectNodeContents(){},getClientRects:()=>rows}),
	createTreeWalker:()=>{let first=true;return {nextNode(){if(!first)return null;first=false;return {parentElement:{closest:()=>false}}}}}
}});
const spec = (i,id="test") => ({
	key:id+"::"+i,arrowId:id,branchIndex:i,pathD:"original"+i,
	startMarker:"arrow",endMarker:i===1?"disc":"arrow",
	lineStyle:"dotted",color:"red",opacity:"0.8",label:"QA",labelHint:{orientation:"vertical",maxRight:18}
});
test("QA11: one trunk and distinct arms in document order for upward, downward and split trees",()=>{
	for (const ys of [[60,80,110,140,160],[30,12],[140,12,85]]) {
		const ports=ys.map(margin);
		const path=buildSharedBranchPath(ports,bounds,[]);
		assert.deepEqual(path.arms.map(a=>a.routePoints[1].y),ys);
		assert.ok(path.arms.every(a=>a.routePoints[0].x===9));
		assert.ok(path.trunk.d.startsWith("M 20 40"));
		assert.equal(path.trunk.labelPoint.x,9);
		assert.deepEqual(ports,ys.map(margin));
	}
});
test("QA11: narrow, incompatible, coincident or missing ports retain original routes",()=>{
	for (const ports of [[margin(70)],[margin(70),margin(71)],[margin(70),margin(40)],
		[margin(70),fluid(90)],[margin(60),{...margin(80),lane:0}],
		[margin(60),margin(NaN)],Array.from({length:65},(_,i)=>margin(70+i*10))])
		assert.equal(buildSharedBranchPath(ports,bounds,[]),null);
	assert.equal(buildSharedBranchPath([fluid(70),fluid(110)],{...bounds,maxSafeX:176},[]),null);
});
test("QA11: default shared spec preserves original indices, direction, style and exactly one label",()=>{
	for(const enabled of [true,false]){
		const f=visibleBoxRouter({},bounds,enabled);
		const specs=[spec(1),spec(4),spec(0,"other")];
		f.share(specs[0].key,margin(140));f.share(specs[1].key,margin(80));
		f.finish(specs,[]);
		assert.equal(specs.length,4);
		const [a,b,other,trunk]=specs;
		assert.deepEqual(other,spec(0,"other"));
		assert.deepEqual([a.branchIndex,b.branchIndex,trunk.branchIndex],[1,4,undefined]);
		assert.deepEqual([a.startMarker,b.startMarker,trunk.startMarker],[null,null,"arrow"]);
		assert.deepEqual([a.endMarker,b.endMarker,trunk.endMarker],["disc","arrow",null]);
		assert.deepEqual(specs.filter(s=>s.arrowId==="test"&&s.label),[trunk]);
		assert.equal(trunk.label,"QA");
		assert.ok(specs.every(s=>s.lineStyle==="dotted"&&s.opacity==="0.8"));
		assert.equal(trunk.key,"trunk::test");
	}
});
test("QA11: opt-out and incomplete groups do not rewrite any spec",()=>{
	for(const enabled of [true,false]){
		const f=visibleBoxRouter({},bounds,true,enabled);
		const specs=[spec(0),spec(1),spec(2)];
		f.share(specs[0].key,margin(80));f.share(specs[1].key,margin(100));
		if(!enabled)f.share(specs[2].key,margin(140));
		f.finish(specs,[]);
		assert.deepEqual(specs,[spec(0),spec(1),spec(2)]);
	}
});
test("QA11: same-row boxes share a clear rail and fall back when both sides are blocked",()=>{
	const a=rect(20,50,48,20), b=rect(108,50,58,20), c=rect(213,50,62,20);
	const ports=[b,c].map(end=>({kind:"inline",start:a,end}));
	const above=rect(10,23,286,20),below=rect(10,77,286,20);
	const top=buildSharedBranchPath(ports,bounds,[a,b,c]);
	assert.ok(top.trunk.labelPoint.y<a.top);
	assert.deepEqual(top.arms.map(arm=>arm.routePoints[1].x),[137,244]);
	assert.ok(buildSharedBranchPath(ports,bounds,[above]).trunk.labelPoint.y>a.bottom);
	assert.equal(buildSharedBranchPath(ports,bounds,[above,below]),null);
	const f=visibleBoxRouter(host([a,b,c]),bounds,true);
	const box=r=>({lineRects:[r],boundsRect:r});
	const specs=[spec(0),spec(1)];
	[b,c].forEach((r,i)=>f(box(a),box(r),true,i,specs[i].key,true));
	f.finish(specs,[a,b,c].map(rect=>({rect})));
	assert.equal(specs[2].pathD,top.trunk.d);
});
test("QA11: fluid references reuse geometry only while the right exits and host bounds are clear",()=>{
	const rows=[],root=host(rows);
	let latest;
	function run(maxSafeX=355){
		const f=visibleBoxRouter(root,{...bounds,maxSafeX},true);
		latest=f.stats;
		const specs=[spec(0),spec(1)];
		[fluid(90),fluid(136)].forEach((p,i)=>f.queue(specs[i].key,p.start,p.end,true));
		f.finish(specs,[]);
		return specs;
	}
	const original=run();
	assert.equal(original.length,3);
	assert.deepEqual(run(),original);
	assert.deepEqual(latest,{hits:1,solves:0});
	assert.equal(run(174).length,2);
	rows.push(rect(220,87,24,15)); // beyond the compact rail
	assert.deepEqual(run(),original);
	rows[0]=rect(190,87,14,15); // directly across the first arm
	assert.equal(run().length,2);
	rows.pop();
	assert.deepEqual(run(),original);
});
test("QA11: avoid a QA10 box rail belonging to a different group",()=>{
	const f=visibleBoxRouter(host([]),bounds,true);
	const box=r=>({lineRects:[r],boundsRect:r});
	const other=f(box(rect(15,49,20,16)),box(rect(290,49,30,16)),true,0,"other");
	assert.equal(other.labelPoint.y,36);
	const specs=[spec(0),spec(1)];
	for (const [i,s] of specs.entries()) {
		f.share(s.key,{kind:"inline",start:rect(55,51),end:rect(110+50*i,51)});
	}
	f.finish(specs,[]);
	assert.ok(specs[2].labelPoint.y>63);
});

test("QA11: compact rail moves only for a real obstruction, respecting viewport limits",()=>{
	const ports=[fluid(90),fluid(136)];
	const lane=(rows,b=bounds)=>buildSharedBranchPath(ports,b,rows)?.trunk.labelPoint.x;
	assert.equal(lane([]),210);
	assert.equal(lane([],{...bounds,contentRight:900,maxSafeX:915}),210);
	assert.equal(lane([],{...bounds,maxSafeX:200}),200);
	assert.equal(lane([rect(199,60,18)]),225);
	assert.equal(lane([rect(199,60,18)],{...bounds,maxSafeX:213}),undefined);
});
test("QA11: horizontal arms curve from the rail with no stub after the last bend",()=>{
	const start=rect(80,50,20,20);
	for (const xs of [[115,150,195],[42,10],[42,115,150]]) {
		const tree=buildSharedBranchPath(xs.map(x=>({kind:"inline",start,end:rect(x,50,20,20)})),bounds,[]);
		assert.ok(tree.arms.every(a=>a.d.includes(" Q ")));
		const rail=tree.crossbar ?? tree.trunk.routePoints.slice(1);
		for (const p of rail) if(p.x!==90) assert.ok(tree.arms.some(a=>a.d.startsWith(`M ${p.x} ${p.y} Q`)));
	}
});
const leadingDot=(y,x)=>({...margin(y),listTarget:{
	dot:{x,y},dotWidth:14,bullet:{x:x-15,y:y+0.5},radius:2.4,lineHeight:24
}});
test("QA11: nested list arms rise over each bullet then approach their own dot",()=>{
	const ports=[leadingDot(80,54),leadingDot(106,90),leadingDot(132,54)];
	const path=buildSharedBranchPath(ports,bounds,[]);
	path.arms.forEach((a,i)=>{
		const {bullet,radius,dot}=ports[i].listTarget;
		assert.ok(a.d.includes(" C "));
		const [crest,tip]=a.routePoints.slice(-2);
		assert.equal(crest.x,bullet.x);
		assert.ok(crest.y<bullet.y-radius-5);
		assert.ok(tip.x<dot.x-7);
		assert.ok(Math.abs(Math.hypot(dot.x-tip.x,dot.y-tip.y)-10.5)<0.01);
	});
});
test("QA11: unsafe list approaches keep the margin stop and indent changes invalidate cached arms",()=>{
	const root={};
	function run(target) {
		const f=visibleBoxRouter(root,bounds,true);
		const specs=[spec(0),spec(1)];
		f.share(specs[0].key,target);f.share(specs[1].key,margin(106));
		f.finish(specs,[]);
		return specs[0].pathD;
	}
	const p=leadingDot(80,54);
	assert.notEqual(run(p),run(leadingDot(80,90)));
	for(const change of [{radius:8},{lineHeight:15},{bullet:{x:51,y:80}},{dot:{x:54,y:90}}])
		assert.equal(run({...p,listTarget:{...p.listTarget,...change}}),run(margin(80)));
});

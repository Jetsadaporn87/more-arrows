import test from "node:test";
import assert from "node:assert/strict";
import { loadTsModule } from "./helpers/loadTsModule.mjs";
const { visibleBoxRouter } = await loadTsModule("src/visibleBoxRouting.ts");
const rect = (left, top, width, height) => ({
	left,
	top,
	width,
	height,
	right: left + width,
	bottom: top + height,
});
const box = (r) => ({ lineRects: [r], boundsRect: r });
const bounds = { left: 0, top: 0, minSafeX: 0, maxSafeX: 360, contentLeft: 5, contentRight: 350 };
function host(rows) {
	return {
		ownerDocument: {
			createRange: () => ({ selectNodeContents() {}, getClientRects: () => rows }),
			createTreeWalker: () => {
				let done = false;
				return {
					nextNode() {
						if (done) return null;
						done = true;
						return { parentElement: { closest: () => false } };
					},
				};
			},
		},
	};
}
function frame(root, enabled = true, target = 280, origin = bounds) {
	const f = visibleBoxRouter(root, origin, enabled);
	const ref = { key: "ref", pathD: "original", labelPoint: { x: 0, y: 0 } };
	f.queue("ref", rect(60, 86, 10, 10), rect(target, 86, 10, 10));
	const hub = rect(20, 44, 44, 20),
		b = rect(254, 44, 62, 20);
	const path = f(box(hub), box(b), true, 1, "hub");
	f.finish([ref], [{ rect: hub }, { rect: b }]);
	return { path, ref, ...f.stats };
}
test("QA10: box rail wins even if dotted point reference is queued first", () => {
	const rows = [rect(75, 45, 165, 18), rect(75, 84, 190, 15)];
	const root = host(rows);
	const first = frame(root);
	assert.ok(first.path.labelPoint.y > 64);
	assert.ok(first.ref.labelPoint.y > 96);
	assert.equal(first.solves, 2);
	const next = frame(root);
	assert.equal(next.hits, 2);
	assert.equal(next.solves, 0);
	assert.deepEqual(next.ref, first.ref);
	rows.push(rect(100, 500, 20, 20));
	assert.equal(frame(root).solves, 0);
	assert.equal(frame(root, true, 300).solves, 1);
	assert.equal(frame(host(rows)).hits, 0);
	assert.equal(frame(root, false).ref.pathD, "original");
	assert.equal(frame(root).hits, 0);
});
test("QA10: obstructed lanes, missing DOM and unavailable space use original path", () => {
	assert.equal(frame({}).ref.pathD, "original");
	const rows = [rect(75, 45, 165, 18), rect(75, 84, 190, 15)];
	const root = host(rows);
	const original = frame(root);
	rows.push(rect(85, 100, 120, 32));
	assert.equal(frame(root).ref.pathD, "original");
	rows.pop();
	assert.deepEqual(frame(root).ref, original.ref);
});
test("QA10: unchanged point geometry skips the arc generator; wrapping and disabled mode restore it", () => {
	const root = host([]);
	let calls = 0;
	function render(y, enabled = true) {
		const f = visibleBoxRouter(root, bounds, enabled);
		f.queue("dot", rect(40, 30, 10, 10), rect(210, y, 10, 10));
		f.diagonal("dot", () => {
			calls++;
			return { d: "original", labelPoint: { x: 120, y: 10 } };
		});
		f.finish([], []);
	}
	render(30);
	render(30);
	assert.equal(calls, 1);
	render(80);
	render(30, false);
	assert.equal(calls, 3);
});

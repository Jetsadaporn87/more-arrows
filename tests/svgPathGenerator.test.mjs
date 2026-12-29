import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { loadTsModule } from "./helpers/loadTsModule.mjs";

const {
	routeBoxPair,
	buildNoteBrace,
	marginBranchTips,
	assignMarginTracks,
	buildMarginArrowPath,
	buildStraightArrowPath,
	buildDiagonalArrowPath,
	computeLogicalBoxGeometry,
	resolveBoxAnchorRect
} = await loadTsModule("src/svgPathGenerator.ts");

const { ArrowsManager } = await loadTsModule("src/arrowsManager.ts");
const { DEFAULT_SETTINGS } = await loadTsModule("src/settings.ts");

function makeRect(left, top, width, height) {
	return {
		left,
		top,
		width,
		height,
		right: left + width,
		bottom: top + height
	};
}

function parseSvgCommands(d) {
	const tokens = d.match(/[A-Za-z]|-?\d+(?:\.\d+)?/g) ?? [];
	const commands = [];
	let i = 0;
	while (i < tokens.length) {
		const cmd = tokens[i++];
		const nums = [];
		while (i < tokens.length && !/^[A-Za-z]$/.test(tokens[i])) {
			nums.push(Number(tokens[i++]));
		}
		commands.push({ cmd, nums });
	}
	return commands;
}

describe("QA-05 visible box routing at a 330px text column", () => {
	const bounds = { contentLeft: 0, contentRight: 330, minSafeX: -42, maxSafeX: 370 };
	const a = makeRect(-2.5, 169, 68, 19);
	const b = makeRect(114, 256, 76, 19);
	const rows = [makeRect(69, 169, 251, 19), makeRect(0, 191, 258, 17),
		makeRect(0, 234, 320, 17), makeRect(0, 256, 110, 19), makeRect(192, 256, 5, 19)];
	test("QA05-R1 route above the intervening words to TargetOne, not back to ReconSrc", () => {
		const src = makeRect(-2,104,67,19), dest = makeRect(210,104,72,19);
		const result = routeBoxPair(src, dest, bounds, [makeRect(68,105,140,16), makeRect(0,126,70,19)], true);
		const cmds = parseSvgCommands(result.d);
		assert.deepEqual(cmds[0].nums, [31.5,101]);
		assert.deepEqual(cmds.at(-1).nums, [246,101]);
		assert.ok(result.labelPoint.y < 101);
	});
	test("QA05-R2 wrapped paragraphs use the gutter, forward and reverse", () => {
		for (const [s,t] of [[a,b],[b,a]]) {
			const path = routeBoxPair(s,t,bounds,rows,false);
			const cmds = parseSvgCommands(path.d);
			assert.ok(cmds.some(c => c.nums[0] < -5));
			assert.ok(cmds.every(c => c.nums[0] >= bounds.minSafeX));
			assert.deepEqual(cmds[0].nums, s===a ? [-5.5,178.5] : [152,278]);
			assert.deepEqual(cmds.at(-1).nums, t===b ? [152,278] : [-5.5,178.5]);
		}
	});
	test("QA05-R4 use the tighter bottom clearance when a paragraph follows", () => {
		const route = routeBoxPair(a,b,bounds,[...rows,makeRect(0,288,250,17)],false);
		assert.ok(route);
		assert.ok(parseSvgCommands(route.d).every(c => c.nums[1] < 287));
	});
	test("QA05-R2 shallow clear links run level between the rows and enter each box vertically", () => {
		const wide = {...bounds, contentRight: 720, maxSafeX: 760};
		for (const gap of [18.38, 26.39]) {
			const upper = makeRect(-2.5, 100, 76, 21.62);
			const lower = makeRect(492, upper.bottom + gap, 85, 21.62);
			const text = [makeRect(75, 101, 490, 19), makeRect(0, lower.top + 1, 490, 19)];
			for (const [s,t] of [[upper,lower],[lower,upper]]) {
				const route = routeBoxPair(s,t,wide,text,false);
				const [start,turn1,turn2,end] = route.routePoints;
				assert.equal(start.x, s.left + s.width/2);
				assert.equal(end.x, t.left + t.width/2);
				assert.equal(turn1.x, start.x);
				assert.equal(turn2.x, end.x);
				assert.equal(turn1.y, turn2.y);
				assert.ok(Math.abs(turn1.y - (upper.bottom + lower.top)/2) < 0.01);
				assert.deepEqual(route.labelPoint, {x:285, y:turn1.y});
				const cmds = parseSvgCommands(route.d);
				assert.deepEqual(cmds.map(c => c.cmd), ["M","L","Q","L","Q","L"]);
				assert.equal(cmds.at(-2).nums[2], cmds.at(-1).nums[0]);
				assert.equal(Math.sign(cmds.at(-1).nums[1] - cmds.at(-2).nums[3]), s===upper ? 1 : -1);
			}
		}
	});
	test("QA05-R2 keep clear direct links when tight, steep, outside bounds or blocked only on the center rail", () => {
		const upper = makeRect(0,0,40,20), lower = makeRect(264,50,40,20);
		assert.equal(routeBoxPair(upper,makeRect(264,34,40,20),bounds,[],false),null);
		assert.equal(routeBoxPair(upper,makeRect(38,50,40,20),bounds,[],false),null);
		assert.equal(routeBoxPair(upper,lower,{...bounds,maxSafeX:280},[],false),null);
		assert.equal(routeBoxPair(upper,lower,bounds,[makeRect(48,34,10,2)],false),null);
		assert.ok(routeBoxPair(upper,lower,bounds,[],false));
	});
	test("QA05-R3 keep clear direct links; leave distinct margin rows on their track", () => {
		assert.equal(routeBoxPair(a,b,bounds,[],false), null);
		assert.equal(routeBoxPair(a,b,bounds,rows,true), null);
	});
});

test("MA-R02 a single brace covers the measured text height and rejects hidden ranges", () => {
	assert.equal(buildNoteBrace(40, 10, 10), null);
	assert.equal(buildNoteBrace(NaN, 0, 30), null);
	const d = buildNoteBrace(40, 10, 80);
	assert.ok(d.startsWith("M 40 10"));
	assert.equal(d.split("M").length, 2);
	assert.ok(d.includes("V 75"));
});

test("MA-R01 separate coincident branch tips within the row, retaining shared source and offscreen anchors", () => {
	for (const y of [20, 80]) {
		const make = () => ({ groupKey: "Hub", startPoint: { x: 32, y: 50 }, endPoint: { x: 32, y }, startOffscreen: 0, endOffscreen: 0 });
		const a = make(), b = make(), hidden = { ...make(), endOffscreen: 1 }, other = { ...make(), groupKey:"other" };
		const offsets = marginBranchTips([a,b,hidden,other]);
		assert.equal(offsets.size, 2);
		assert.equal(Math.abs(offsets.get(a).y - offsets.get(b).y), 9);
		assert.equal((offsets.get(a).y + offsets.get(b).y)/2, y);
		assert.deepEqual(a, make());
	}
});

describe("assignMarginTracks", () => {
	test("reuses track 0 for non-overlapping intervals", () => {
		const tracks = assignMarginTracks(
			[
				{ key: "a1", minY: 100, maxY: 200 },
				{ key: "a2", minY: 240, maxY: 340 },
				{ key: "a3", minY: 400, maxY: 500 }
			],
			120
		);
		assert.equal(tracks.get("a1"), 0);
		assert.equal(tracks.get("a2"), 0);
		assert.equal(tracks.get("a3"), 0);
	});

	test("sorts 4 overlapping Desktop arrows shorter-span-inner with step=3", () => {
		const tracks = assignMarginTracks(
			[
				{ key: "longest", minY: 100, maxY: 400 },
				{ key: "short", minY: 100, maxY: 140 },
				{ key: "long", minY: 100, maxY: 280 },
				{ key: "medium", minY: 100, maxY: 200 }
			],
			120
		);
		assert.equal(tracks.get("short"), 0);
		assert.equal(tracks.get("medium"), 3);
		assert.equal(tracks.get("long"), 6);
		assert.equal(tracks.get("longest"), 9);
	});

	test("reserves explicit tracks 0, 1, and 10 and routes auto arrows around them", () => {
		const tracks = assignMarginTracks(
			[
				{ key: "exp0", minY: 100, maxY: 300, explicitTrack: 0 },
				{ key: "exp1", minY: 100, maxY: 300, explicitTrack: 1 },
				{ key: "exp10", minY: 100, maxY: 300, explicitTrack: 10 },
				{ key: "auto1", minY: 100, maxY: 220 },
				{ key: "auto2", minY: 100, maxY: 260 },
				{ key: "auto3", minY: 100, maxY: 300 }
			],
			120
		);

		assert.equal(tracks.get("exp0"), 0);
		assert.equal(tracks.get("exp1"), 1);
		assert.equal(tracks.get("exp10"), 10);

		const step = 3;
		const explicitTracks = [0, 1, 10];
		const autoTracks = [tracks.get("auto1"), tracks.get("auto2"), tracks.get("auto3")];

		// Auto tracks must avoid colliding within step=3 of any overlapping explicit track
		for (const t of autoTracks) {
			for (const exp of explicitTracks) {
				assert.ok(
					Math.abs(t - exp) >= step,
					`Auto track ${t} collided with explicit track ${exp} (step=${step})`
				);
			}
		}

		// With step=3, exp0/exp1 block 0 & 3, exp10 blocks 9 & 12 -> available inner lanes are 6, 15, 18
		assert.deepEqual(autoTracks, [6, 15, 18]);
	});

	test("uses step=5 on mobile narrow gutter (< 60px)", () => {
		const tracks = assignMarginTracks(
			[
				{ key: "m1", minY: 50, maxY: 120 },
				{ key: "m2", minY: 50, maxY: 180 },
				{ key: "m3", minY: 50, maxY: 240 },
				{ key: "m4", minY: 50, maxY: 300 }
			],
			36
		);
		assert.equal(tracks.get("m1"), 0);
		assert.equal(tracks.get("m2"), 5);
		assert.equal(tracks.get("m3"), 10);
		assert.equal(tracks.get("m4"), 15);
	});

	test("handles dense 15-arrow overflow gracefully within [0, 30]", () => {
		const items = Array.from({ length: 15 }, (_, idx) => ({
			key: `dense-${String(idx).padStart(2, "0")}`,
			minY: 100,
			maxY: 200 + idx * 15
		}));

		const desktopTracks = assignMarginTracks(items, 140);
		assert.equal(desktopTracks.size, 15);
		const usedDesktop = new Set();
		for (const item of items) {
			const t = desktopTracks.get(item.key);
			assert.equal(typeof t, "number");
			assert.ok(Number.isFinite(t) && t >= 0 && t <= 30, `Track out of bounds: ${t}`);
			usedDesktop.add(t);
		}
		// Desktop step=3 yields 11 distinct lanes (0, 3, 6, ..., 30) before overflow sharing
		assert.equal(usedDesktop.size, 11);

		const mobileTracks = assignMarginTracks(items, 32);
		assert.equal(mobileTracks.size, 15);
		const usedMobile = new Set();
		for (const item of items) {
			const t = mobileTracks.get(item.key);
			assert.ok(Number.isFinite(t) && t >= 0 && t <= 30, `Mobile track out of bounds: ${t}`);
			usedMobile.add(t);
		}
		// Mobile step=5 yields 7 distinct lanes (0, 5, 10, ..., 30) before overflow sharing
		assert.equal(usedMobile.size, 7);
	});
});

describe("buildMarginArrowPath", () => {
	test("preserves trunkX <= anchorX invariant even when textLeft < minSafeX", () => {
		const start = { x: 6, y: 100 };
		const end = { x: 18, y: 240 };
		const anchorX = Math.min(start.x, end.x); // 6 < minSafeX (14)

		const res = buildMarginArrowPath(start, end, {
			minSafeX: 14,
			track: 6,
			startOffscreen: 0,
			endOffscreen: 0
		});

		assert.ok(res !== null);
		const trunkX = res.labelPoint.x;
		assert.ok(
			trunkX <= anchorX,
			`Expected trunkX (${trunkX}) <= anchorX (${anchorX})`
		);
		assert.equal(trunkX, anchorX);
		assert.equal(res.labelPoint.y, 170);

		// Verify no command coordinate reverses to the left of trunkX
		const cmds = parseSvgCommands(res.d);
		for (const { nums } of cmds) {
			for (let i = 0; i < nums.length; i += 2) {
				assert.ok(
					nums[i] >= trunkX - 0.01,
					`Path X coordinate ${nums[i]} went left of trunkX ${trunkX}`
				);
			}
		}
	});

	test("keeps trunkX >= minSafeX and <= anchorX on narrow mobile gutter across tracks 0..30", () => {
		const minSafeX = 10;
		const anchorX = 34;
		let prevTrunkX = Infinity;

		for (const track of [0, 5, 15, 30]) {
			const res = buildMarginArrowPath(
				{ x: anchorX, y: 80 },
				{ x: anchorX, y: 220 },
				{
					minSafeX,
					track,
					startOffscreen: 0,
					endOffscreen: 0
				}
			);

			assert.ok(res !== null);
			const trunkX = res.labelPoint.x;
			assert.ok(
				trunkX >= minSafeX,
				`Expected trunkX (${trunkX}) >= minSafeX (${minSafeX}) for track ${track}`
			);
			assert.ok(
				trunkX <= anchorX,
				`Expected trunkX (${trunkX}) <= anchorX (${anchorX}) for track ${track}`
			);
			assert.ok(
				trunkX <= prevTrunkX,
				`Expected deeper/equal trunk for higher track ${track}: ${trunkX} vs ${prevTrunkX}`
			);
			prevTrunkX = trunkX;
		}
	});

	test("handles offscreen start/end segments cleanly", () => {
		const bothOff = buildMarginArrowPath(
			{ x: 120, y: 0 },
			{ x: 120, y: 400 },
			{ minSafeX: 12, track: 0, startOffscreen: -1, endOffscreen: 1 }
		);
		assert.ok(bothOff !== null);
		assert.ok(!bothOff.d.includes("Q"), "Fully offscreen trunk should be a straight vertical line");

		const startOff = buildMarginArrowPath(
			{ x: 120, y: 0 },
			{ x: 120, y: 200 },
			{ minSafeX: 12, track: 0, startOffscreen: -1, endOffscreen: 0 }
		);
		assert.ok(startOff !== null);
		assert.equal((startOff.d.match(/\bQ\b/g) ?? []).length, 1);

		const endOff = buildMarginArrowPath(
			{ x: 120, y: 100 },
			{ x: 120, y: 500 },
			{ minSafeX: 12, track: 0, startOffscreen: 0, endOffscreen: 1 }
		);
		assert.ok(endOff !== null);
		assert.equal((endOff.d.match(/\bQ\b/g) ?? []).length, 1);
	});
});

describe("buildStraightArrowPath", () => {
	test("returns segmentDx/segmentDy and trims dot radius without line-height inflation", () => {
		// Same center (200, 100) -> (200, 200), same dot width 11,
		// but one pair has tall line-height (height=30) vs tight dot (height=11).
		const tallStart = makeRect(194.5, 85, 11, 30); // center (200, 100)
		const tallEnd = makeRect(194.5, 185, 11, 30); // center (200, 200)

		const compactStart = makeRect(194.5, 94.5, 11, 11); // center (200, 100)
		const compactEnd = makeRect(194.5, 194.5, 11, 11); // center (200, 200)

		const tallPath = buildStraightArrowPath(tallStart, tallEnd, false, false);
		const compactPath = buildStraightArrowPath(compactStart, compactEnd, false, false);

		assert.ok(tallPath !== null && compactPath !== null);
		assert.equal(tallPath.d, compactPath.d);
		assert.equal(tallPath.segmentDx, 0);
		// Dot radius = min(11/2, 5.5) = 5.5; trim per end = 5.5 + 3.5 = 9; 100 - 18 = 82
		assert.ok(Math.abs(tallPath.segmentDy - 82) < 0.01, `Expected segmentDy ~ 82, got ${tallPath.segmentDy}`);
		assert.deepEqual(tallPath.labelPoint, { x: 200, y: 150 });
	});

	test("attaches box endpoints to outer perimeters and reports diagonal segmentDx/segmentDy", () => {
		const startBox = makeRect(100, 100, 80, 24); // center (140, 112), bottom 124
		const endBox = makeRect(220, 200, 80, 24); // center (260, 212), top 200

		const res = buildStraightArrowPath(startBox, endBox, true, true);
		assert.ok(res !== null);
		// Vertically separated -> start at (140, 127.5), end at (260, 196.5)
		assert.ok(Math.abs(res.segmentDx - 120) < 0.01);
		assert.ok(Math.abs(res.segmentDy - 69) < 0.01);
		assert.equal(res.d, "M 140 127.5 L 260 196.5");
	});
});

describe("buildDiagonalArrowPath", () => {
	test("Case 1: same visual line non-box dots draw a gentle arc above the line", () => {
		const startRect = makeRect(100, 120, 10, 20);
		const endRect = makeRect(240, 122, 10, 20);

		const res = buildDiagonalArrowPath({
			startRect,
			endRect,
			startLineRect: makeRect(50, 120, 500, 22),
			endLineRect: makeRect(50, 120, 500, 22),
			contentRight: 550,
			maxSafeX: 650,
			style: "fluid",
			startIsBox: false,
			endIsBox: false
		});

		assert.ok(res !== null);
		const cmds = parseSvgCommands(res.d);
		assert.equal(cmds[0].cmd, "M");
		assert.equal(cmds[1].cmd, "Q");
		const ctrlY = cmds[1].nums[1];
		assert.ok(ctrlY < startRect.top - 3, `Expected arc control point above line, got ctrlY=${ctrlY}`);
		assert.ok(res.labelPoint.y < startRect.top - 3);
	});

	test("Case 2: adjacent lines use dot radius (ignoring line-height) and pullX smooth cubic curve", () => {
		// Tall line-height dots on adjacent paragraphs (verticalGap = 16 <= 28, no intervening line)
		const startRect = makeRect(120, 100, 10, 26); // center (125, 113), r=5 -> startRimY = 113 + 5 + 3.5 = 121.5
		const endRect = makeRect(320, 142, 10, 26); // center (325, 155), r=5 -> endRimY = 155 - 5 - 3.5 = 146.5

		const res = buildDiagonalArrowPath({
			startRect,
			endRect,
			startLineRect: makeRect(50, 100, 450, 26),
			endLineRect: makeRect(50, 142, 450, 26),
			contentRight: 500,
			maxSafeX: 600,
			style: "fluid",
			startIsBox: false,
			endIsBox: false,
			hasInterveningLine: false
		});

		assert.ok(res !== null);
		const cmds = parseSvgCommands(res.d);
		assert.equal(cmds[0].cmd, "M");
		assert.equal(cmds[1].cmd, "C");

		const [sx, sy] = cmds[0].nums;
		const [c1x, c1y, c2x, c2y, ex, ey] = cmds[1].nums;

		assert.equal(sx, 125);
		assert.equal(sy, 121.5);
		assert.equal(ex, 325);
		assert.equal(ey, 146.5);

		// pullX pulls c1 right of sx and c2 left of ex symmetrically
		assert.ok(c1x > sx, `Expected c1x (${c1x}) > sx (${sx}) due to pullX`);
		assert.ok(c2x < ex, `Expected c2x (${c2x}) < ex (${ex}) due to pullX`);
		assert.ok(Math.abs((c1x - sx) - (ex - c2x)) < 0.02, "Expected symmetric pullX handles");
		assert.equal(c1y, c2y);
		assert.ok(c1y > sy && c1y < ey, "Cubic control points must stay strictly inside inter-line gap");
	});

	test("Case 3: intervening text routes via right-edge bypass with multi-arrow lane separation >= 5px", () => {
		const startRect = makeRect(140, 100, 10, 20);
		const endRect = makeRect(180, 280, 10, 20);
		const startLineRect = makeRect(50, 100, 500, 22);
		const endLineRect = makeRect(50, 280, 500, 22);
		const contentRight = 550;
		const maxSafeX = 640;

		const lanes = [0, 1, 2].map((multiIndex) =>
			buildDiagonalArrowPath({
				startRect,
				endRect,
				startLineRect,
				endLineRect,
				contentRight,
				maxSafeX,
				style: "fluid",
				startIsBox: false,
				endIsBox: false,
				multiIndex,
				multiCount: 3,
				hasInterveningLine: true,
				startHasTextToRight: true,
				endHasTextToRight: true
			})
		);

		for (const lane of lanes) {
			assert.ok(lane !== null);
			assert.ok(lane.d.includes("Q"), "Right-edge bypass should have rounded polyline corners");
			assert.ok(
				lane.labelPoint.x >= contentRight + 5,
				`Expected routeX (${lane.labelPoint.x}) >= contentRight + 5 (${contentRight + 5})`
			);
			assert.ok(
				lane.labelPoint.x <= maxSafeX,
				`Expected routeX (${lane.labelPoint.x}) <= maxSafeX (${maxSafeX})`
			);
		}

		const gap01 = lanes[1].labelPoint.x - lanes[0].labelPoint.x;
		const gap12 = lanes[2].labelPoint.x - lanes[1].labelPoint.x;
		assert.ok(gap01 >= 5, `Expected lane separation >= 5px between lane 0 and 1, got ${gap01}`);
		assert.ok(gap12 >= 5, `Expected lane separation >= 5px between lane 1 and 2, got ${gap12}`);
	});
});

describe("computeLogicalBoxGeometry & resolveBoxAnchorRect (P1-01 / P1-02)", () => {
	test("merges 6 mixed-formatting inline fragments on the same visual line into 1 unified box", () => {
		const fragments = [
			makeRect(60, 100, 38, 18),
			makeRect(98, 99, 44, 20),
			makeRect(142, 100, 16, 18),
			makeRect(158, 99, 52, 20),
			makeRect(210, 100, 22, 18),
			makeRect(232, 100, 48, 18)
		];

		const geom = computeLogicalBoxGeometry(fragments);
		assert.ok(geom !== null);
		assert.equal(geom.lineRects.length, 1);
		assert.equal(geom.lineRects[0].left, 57.5);
		assert.equal(geom.lineRects[0].right, 282.5);
		assert.equal(geom.lineRects[0].top, 97.5);
		assert.equal(geom.lineRects[0].bottom, 120.5);
		assert.deepEqual(geom.boundsRect, geom.lineRects[0]);
	});

	test("separates visually wrapped lines cleanly, prevents vertical stroke collision, and picks directional anchor", () => {
		const fragments = [
			makeRect(80, 100, 90, 19),
			makeRect(170, 99, 130, 20),
			makeRect(40, 120, 110, 19),
			makeRect(150, 120, 70, 19)
		];

		const geom = computeLogicalBoxGeometry(fragments, { padX: 2.5, padY: 1.5 });
		assert.ok(geom !== null);
		assert.equal(geom.lineRects.length, 2);
		assert.ok(
			geom.lineRects[0].bottom <= geom.lineRects[1].top - 1 + 0.001,
			"Wrapped line boxes must not collide vertically"
		);

		const downwardAnchor = resolveBoxAnchorRect(geom, 300);
		assert.equal(downwardAnchor, geom.lineRects[1]);
		const upwardAnchor = resolveBoxAnchorRect(geom, 20);
		assert.equal(upwardAnchor, geom.lineRects[0]);
		assert.equal(resolveBoxAnchorRect(geom, null), geom.boundsRect);
	});

	test("clamps left edge away from task-list checkbox only on checkbox row without clipping wrapped line 2", () => {
		const checkboxRect = makeRect(20, 100, 16, 16);
		const fragments = [
			makeRect(37, 100, 180, 18),
			makeRect(22, 128, 140, 18)
		];

		const geom = computeLogicalBoxGeometry(fragments, {
			avoidRects: [checkboxRect]
		});
		assert.ok(geom !== null);
		assert.equal(geom.lineRects.length, 2);
		assert.ok(geom.lineRects[0].left >= checkboxRect.right + 2);
		assert.equal(geom.lineRects[1].left, 19.5);
	});

	test("ArrowsManager aggregates all fragments of a logical endpoint without mixing distinct endpoints", () => {
		const prev = {
			HTMLElement: globalThis.HTMLElement,
			Element: globalThis.Element,
			document: globalThis.document,
			window: globalThis.window
		};

		class SimNode {
			constructor(tag, attrs = {}, cls = "") {
				this.tagName = tag.toUpperCase();
				this._cls = new Set(cls.split(/\s+/).filter(Boolean));
				this.attrs = { ...attrs };
				this.children = [];
				this.parentElement = null;
				this.style = {};
				this.rect = makeRect(0, 0, 10, 10);
				this.clientRects = null;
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
			hasClass(x) {
				return this._cls.has(x);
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
				if (this === target) return true;
				return this.children.some((c) => c.contains(target));
			}
			getBoundingClientRect() {
				return this.rect;
			}
			getClientRects() {
				return this.clientRects ?? [this.rect];
			}
			closest() {
				return null;
			}
			querySelector(sel) {
				return this.querySelectorAll(sel)[0] ?? null;
			}
			querySelectorAll(sel) {
				const out = [];
				const walk = (n) => {
					for (const c of n.children) {
						if (sel.startsWith(".") && c._cls.has(sel.slice(1))) out.push(c);
						else if (sel.startsWith("[")) {
							const m = sel.match(/^\[([^=]+)="([^"]+)"\]$/);
							if (m && c.attrs[m[1]] === m[2]) out.push(c);
						}
						walk(c);
					}
				};
				walk(this);
				return out;
			}
		}

		globalThis.HTMLElement = SimNode;
		globalThis.Element = SimNode;
		globalThis.document = {
			createElementNS: (_ns, tag) => new SimNode(tag)
		};
		globalThis.window = {
			getComputedStyle: () => ({ paddingLeft: "0", paddingRight: "0" })
		};

		try {
			const svgHost = new SimNode("div", {}, "cm-sizer");
			svgHost.rect = makeRect(0, 0, 700, 500);
			const scrollDOM = new SimNode("div", {}, "cm-scroller");
			scrollDOM.rect = makeRect(0, 0, 700, 500);
			const contentDOM = new SimNode("div", {}, "cm-content");
			contentDOM.rect = makeRect(20, 0, 660, 500);

			const svg = new SimNode("svg", {}, "more-arrows-svg");
			svgHost.appendChild(svg);

			const startAnchorEl = new SimNode("span", { "data-arrow-pos": "0" }, "arrow-identifier-prettified-circle");
			startAnchorEl.rect = makeRect(50, 100, 0, 18);
			contentDOM.appendChild(startAnchorEl);

			const fragRects = [makeRect(50, 100, 70, 18), makeRect(120, 100, 90, 18), makeRect(210, 100, 80, 18)];
			for (const fr of fragRects) {
				const span = new SimNode("span", { "data-arrow-box-for": "0", "data-arrow-id": "a1" }, "arrow-box");
				span.rect = fr;
				contentDOM.appendChild(span);
			}

			const endAnchorEl = new SimNode("span", { "data-arrow-pos": "100" }, "arrow-identifier-prettified-circle");
			endAnchorEl.rect = makeRect(140, 220, 0, 18);
			contentDOM.appendChild(endAnchorEl);

			const endBox = new SimNode("span", { "data-arrow-box-for": "100", "data-arrow-id": "a1" }, "arrow-box");
			endBox.rect = makeRect(140, 220, 60, 18);
			contentDOM.appendChild(endBox);

			const fakeView = {
				viewport: { from: 0, to: 500 },
				scrollDOM,
				contentDOM,
				state: {
					doc: { length: 200 },
					facet: () => DEFAULT_SETTINGS
				}
			};

			const manager = new ArrowsManager(fakeView, svg, svgHost);
			manager.drawArrows([
				{
					identifier: "a1",
					start: {
						from: 0,
						to: 20,
						arrowData: {
							identifier: "a1",
							arrowSource: "a1|#1e90ff|straight,box",
							isStart: true,
							type: "straight",
							isBox: true,
							color: "#1e90ff",
							opacity: 1
						}
					},
					ends: [
						{
							from: 100,
							to: 108,
							arrowData: {
								identifier: "a1",
								arrowSource: "a1|box",
								isStart: false,
								isBox: true,
								opacity: 1
							}
						}
					],
					boxClosings: []
				}
			]);

			const drawnBoxes = svg.querySelectorAll(".more-arrows-box");
			assert.equal(drawnBoxes.length, 2, "Should emit 1 merged box for start + 1 box for end (not 4)");
			assert.equal(Number(drawnBoxes[0].attrs.x), 47.5);
			assert.equal(Number(drawnBoxes[0].attrs.width), 245);

			const paths = svg.querySelectorAll(".more-arrows-path");
			assert.equal(paths.length, 1);
			const cmds = parseSvgCommands(paths[0].attrs.d);
			assert.equal(cmds[0].nums[0], 170);
		} finally {
			globalThis.HTMLElement = prev.HTMLElement;
			globalThis.Element = prev.Element;
			globalThis.document = prev.document;
			globalThis.window = prev.window;
		}
	});

	test("ArrowsManager suppresses start box when all ends are folded and never steals unrelated endpoint boxes on fallback", () => {
		const prev = {
			HTMLElement: globalThis.HTMLElement,
			Element: globalThis.Element,
			document: globalThis.document,
			window: globalThis.window
		};

		class SimEl {
			constructor(tag, attrs = {}, cls = "") {
				this.tagName = tag.toUpperCase();
				this._cls = new Set(cls.split(/\s+/).filter(Boolean));
				this.attrs = { ...attrs };
				this.children = [];
				this.parentElement = null;
				this.style = {};
				this.rect = makeRect(0, 0, 10, 10);
				this.offsetLeft = 0;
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
			hasClass(x) {
				return this._cls.has(x);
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
				return [this.rect];
			}
			closest(sel) {
				const cls = sel.startsWith(".") ? sel.slice(1) : sel;
				let cur = this;
				while (cur) {
					if (cur._cls.has(cls)) return cur;
					cur = cur.parentElement;
				}
				return null;
			}
			querySelector(sel) {
				return this.querySelectorAll(sel)[0] ?? null;
			}
			querySelectorAll(sel) {
				const out = [];
				const walk = (n) => {
					for (const c of n.children) {
						if (sel.startsWith(".") && c._cls.has(sel.slice(1))) out.push(c);
						else if (sel.startsWith("[")) {
							const m = sel.match(/^\[([^=]+)="([^"]+)"\]$/);
							if (m && c.attrs[m[1]] === m[2]) out.push(c);
						}
						walk(c);
					}
				};
				walk(this);
				return out;
			}
		}

		globalThis.HTMLElement = SimEl;
		globalThis.Element = SimEl;
		globalThis.document = {
			createElementNS: (_ns, tag) => new SimEl(tag)
		};
		globalThis.window = {
			getComputedStyle: () => ({ paddingLeft: "0", paddingRight: "0" })
		};

		try {
			const svgHost = new SimEl("div", {}, "cm-sizer");
			svgHost.rect = makeRect(0, 0, 700, 500);
			const scrollDOM = new SimEl("div", {}, "cm-scroller");
			scrollDOM.rect = makeRect(0, 0, 700, 500);
			const contentDOM = new SimEl("div", {}, "cm-content");
			contentDOM.rect = makeRect(20, 0, 660, 500);

			const svg = new SimEl("svg", {}, "more-arrows-svg");
			svgHost.appendChild(svg);

			const line = new SimEl("div", {}, "cm-line");
			line.rect = makeRect(20, 100, 600, 22);
			contentDOM.appendChild(line);

			const unownedStartEl = new SimEl("span", { "data-arrow-pos": "10" }, "arrow-identifier");
			unownedStartEl.rect = makeRect(40, 100, 20, 18);
			unownedStartEl.offsetLeft = 40;
			line.appendChild(unownedStartEl);

			const otherBoxEl = new SimEl(
				"span",
				{ "data-arrow-box-for": "40", "data-arrow-id": "a2" },
				"arrow-box"
			);
			otherBoxEl.rect = makeRect(200, 100, 80, 18);
			otherBoxEl.offsetLeft = 200;
			line.appendChild(otherBoxEl);

			const a1StartEl = new SimEl("span", { "data-arrow-pos": "0" }, "arrow-identifier-prettified-circle");
			a1StartEl.rect = makeRect(50, 50, 0, 18);
			contentDOM.appendChild(a1StartEl);

			const a1StartBox = new SimEl("span", { "data-arrow-box-for": "0", "data-arrow-id": "a1" }, "arrow-box");
			a1StartBox.rect = makeRect(50, 50, 90, 18);
			contentDOM.appendChild(a1StartBox);

			const a1EndEl = new SimEl("span", { "data-arrow-pos": "150" }, "arrow-identifier-prettified-circle");
			a1EndEl.rect = makeRect(120, 260, 0, 18);
			contentDOM.appendChild(a1EndEl);

			let foldEnd = true;
			const fakeView = {
				viewport: { from: 0, to: 500 },
				scrollDOM,
				contentDOM,
				state: {
					doc: { length: 300 },
					facet: () => DEFAULT_SETTINGS,
					__foldedRangesBetween(from, to, cb) {
						if (foldEnd && from <= 200 && to >= 120) {
							cb(120, 200);
						}
					}
				}
			};

			const manager = new ArrowsManager(fakeView, svg, svgHost);

			// 1. Non-stealing fallback: arrowFrom=10 has no box; must NOT attach to [data-arrow-box-for="40"] on same line
			assert.deepEqual(manager.findBoxElements(unownedStartEl, 10), []);
			assert.deepEqual(manager.findBoxElements(otherBoxEl, 40), [otherBoxEl]);

			// 2. Folded end (pos 150 inside fold [120, 200]): must suppress both paths AND start box
			const collections = [
				{
					identifier: "a1",
					start: {
						from: 0,
						to: 20,
						arrowData: {
							identifier: "a1",
							arrowSource: "a1|#1e90ff|straight,box",
							isStart: true,
							type: "straight",
							isBox: true,
							color: "#1e90ff",
							opacity: 1
						}
					},
					ends: [
						{
							from: 150,
							to: 154,
							arrowData: {
								identifier: "a1",
								arrowSource: "a1",
								isStart: false,
								opacity: 1
							}
						}
					],
					boxClosings: []
				}
			];

			manager.drawArrows(collections);
			assert.equal(svg.querySelectorAll(".more-arrows-box").length, 0);
			assert.equal(svg.querySelectorAll(".more-arrows-path").length, 0);

			// Unfold -> start box and arrow path render cleanly
			foldEnd = false;
			manager.drawArrows(collections);
			assert.equal(svg.querySelectorAll(".more-arrows-box").length, 1);
			assert.equal(svg.querySelectorAll(".more-arrows-path").length, 1);
			assert.equal(svg.querySelectorAll(".more-arrows-path")[0].getAttribute("data-arrow-branch"), "0");
		} finally {
			globalThis.HTMLElement = prev.HTMLElement;
			globalThis.Element = prev.Element;
			globalThis.document = prev.document;
			globalThis.window = prev.window;
		}
	});

	test("SvgOverlayRenderer disambiguates stacked branches via elementsFromPoint and supports external selection + reconnect origin classes", async () => {
		const prevDoc = globalThis.document;
		const { SvgOverlayRenderer } = await loadTsModule("src/svgOverlayRenderer.ts");

		const createSvgEl = (tag) => {
			const attrs = {};
			const classes = new Set();
			const children = [];
			const listeners = new Map();
			const el = {
				tagName: tag,
				children,
				style: {},
				classList: {
					add(c) { classes.add(c); },
					remove(c) { classes.delete(c); },
					contains(c) { return classes.has(c); }
				},
				setAttribute(k, v) { attrs[k] = String(v); },
				getAttribute(k) { return k in attrs ? attrs[k] : null; },
				removeAttribute(k) { delete attrs[k]; },
				appendChild(c) { c.parentElement = el; children.push(c); return c; },
				replaceChildren() { children.length = 0; },
				remove() { el.parentElement = null; },
				contains(node) {
					if (node === el) return true;
					return children.some((c) => c.contains(node));
				},
				closest(sel) {
					const parts = sel.split(",").map((s) => s.trim());
					for (const p of parts) {
						if (p.startsWith(".") && classes.has(p.slice(1))) return el;
						if (p === "[data-arrow-id]" && "data-arrow-id" in attrs) return el;
					}
					return null;
				},
				querySelectorAll(sel) {
					const out = [];
					const walk = (n) => {
						for (const c of n.children) {
							if (sel === "[data-arrow-id]" && c.getAttribute("data-arrow-id") !== null) out.push(c);
							if (sel === ".is-focused" && c.classList.contains("is-focused")) out.push(c);
							walk(c);
						}
					};
					walk(el);
					return out;
				},
				addEventListener(type, fn) {
					const list = listeners.get(type) ?? [];
					list.push(fn);
					listeners.set(type, list);
				},
				removeEventListener(type, fn) {
					const list = listeners.get(type) ?? [];
					listeners.set(type, list.filter((f) => f !== fn));
				},
				dispatchEvent(ev) {
					if (typeof ev.preventDefault !== "function") ev.preventDefault = () => {};
					if (typeof ev.stopPropagation !== "function") ev.stopPropagation = () => {};
					for (const fn of listeners.get(ev.type) ?? []) fn(ev);
				}
			};
			return el;
		};

		let hitStack = [];
		globalThis.document = {
			createElementNS(_ns, tag) {
				return createSvgEl(tag);
			},
			elementsFromPoint() {
				return hitStack;
			}
		};

		try {
			const svg = createSvgEl("svg");
			const renderer = new SvgOverlayRenderer(svg);
			const receivedMatches = [];
			let cleared = 0;
			renderer.setSelectionHandlers({
				onSelectionMatches(matches) {
					receivedMatches.push(matches);
				},
				onClearSelection() {
					cleared += 1;
				}
			});

			renderer.syncArrows(
				[
					{
						key: "a1::0",
						arrowId: "a1",
						branchIndex: 0,
						pathD: "M 0 0 L 10 10",
						color: "#1e90ff",
						opacity: "1",
						startMarker: "disc",
						endMarker: "arrow"
					},
					{
						key: "a1::1",
						arrowId: "a1",
						branchIndex: 1,
						pathD: "M 0 0 L 10 20",
						color: "#1e90ff",
						opacity: "1",
						startMarker: "disc",
						endMarker: "arrow"
					}
				],
				{ minSafeX: 0, maxSafeX: 500 }
			);

			const hitboxes = svg.children[3].children;
			assert.equal(hitboxes.length, 2);
			assert.equal(hitboxes[0].getAttribute("data-arrow-branch"), "0");
			assert.equal(hitboxes[1].getAttribute("data-arrow-branch"), "1");
			assert.equal(hitboxes[0].getAttribute("stroke"), "#000");
			assert.equal(hitboxes[0].getAttribute("stroke-opacity"), "0");

			// Simulate elementsFromPoint returning both stacked hitboxes
			hitStack = [hitboxes[1], hitboxes[0]];
			renderer.attachInteractionRoot(svg);
			svg.dispatchEvent({ type: "click", target: hitboxes[1], clientX: 50, clientY: 50 });
			assert.deepEqual(receivedMatches[0], [
				{ arrowId: "a1", branchIndex: 1 },
				{ arrowId: "a1", branchIndex: 0 }
			]);

			// Clicking empty space triggers clear handler
			hitStack = [];
			svg.dispatchEvent({ type: "click", target: svg, clientX: 1, clientY: 1 });
			assert.equal(cleared, 1);

			// Reconnect origin highlight toggles strictly on the specified branch
			renderer.setReconnectOrigin("a1", 1);
			const paths = svg.children[2].children;
			assert.equal(paths[0].classList.contains("more-arrows-reconnect-origin"), false);
			assert.equal(paths[1].classList.contains("more-arrows-reconnect-origin"), true);
		} finally {
			globalThis.document = prevDoc;
		}
	});

	test("Stage B: SvgOverlayRenderer gates Live Preview / Reading View selection on .more-arrows-connection-mode, handles touch short-tap without blocking scroll, and suppresses duplicate synthetic click", async () => {
		const { SvgOverlayRenderer } = await loadTsModule("src/svgOverlayRenderer.ts");
		const prevDoc = globalThis.document;

		const makeDomNode = (tagName) => {
			const listeners = new Map();
			const classes = new Set();
			const attrs = {};
			const node = {
				tagName: tagName.toUpperCase(),
				children: [],
				parentElement: null,
				style: {},
				classList: {
					add: (...xs) => xs.forEach((x) => classes.add(x)),
					remove: (...xs) => xs.forEach((x) => classes.delete(x)),
					contains: (x) => classes.has(x),
					toggle: (x, f) => (f === undefined ? (classes.has(x) ? classes.delete(x) : classes.add(x)) : f ? classes.add(x) : classes.delete(x))
				},
				appendChild(child) {
					child.parentElement = node;
					node.children.push(child);
					return child;
				},
				setAttribute: (k, v) => { attrs[k] = String(v); },
				getAttribute: (k) => (k in attrs ? attrs[k] : null),
				removeAttribute: (k) => { delete attrs[k]; },
				remove() {
					if (!node.parentElement) return;
					node.parentElement.children = node.parentElement.children.filter((c) => c !== node);
					node.parentElement = null;
				},
				replaceChildren() { node.children = []; },
				querySelectorAll() { return []; },
				contains(other) {
					let cur = other;
					while (cur) {
						if (cur === node) return true;
						cur = cur.parentElement;
					}
					return false;
				},
				closest(sel) {
					const wants = sel.split(",").map((s) => s.trim().replace(/^\./, ""));
					let cur = node;
					while (cur) {
						if (wants.some((w) => cur.classList.contains(w))) return cur;
						cur = cur.parentElement;
					}
					return null;
				},
				addEventListener: (t, fn) => {
					const arr = listeners.get(t) ?? [];
					arr.push(fn);
					listeners.set(t, arr);
				},
				removeEventListener: (t, fn) => {
					listeners.set(t, (listeners.get(t) ?? []).filter((f) => f !== fn));
				},
				listenerCount: () => Array.from(listeners.values()).reduce((s, a) => s + a.length, 0),
				dispatchEvent(ev) {
					const eventObj = {
						...ev,
						defaultPrevented: false,
						propagationStopped: false,
						preventDefault() { this.defaultPrevented = true; },
						stopPropagation() { this.propagationStopped = true; }
					};
					for (const fn of [...(listeners.get(ev.type) ?? [])]) {
						fn(eventObj);
					}
					return eventObj;
				}
			};
			return node;
		};

		let hitStack = [];
		globalThis.document = {
			createElementNS: (_ns, tag) => makeDomNode(tag),
			elementsFromPoint: () => hitStack
		};

		try {
			const viewRoot = makeDomNode("div");
			viewRoot.classList.add("markdown-source-view");
			const sizerRoot = makeDomNode("div");
			sizerRoot.classList.add("cm-sizer");
			viewRoot.appendChild(sizerRoot);
			const svg = makeDomNode("svg");
			sizerRoot.appendChild(svg);

			const renderer = new SvgOverlayRenderer(svg);
			const selections = [];
			renderer.setSelectionHandlers({
				onSelectionMatches(matches) {
					selections.push(matches);
				}
			});
			renderer.syncArrows(
				[
					{
						key: "m1::0",
						arrowId: "m1",
						branchIndex: 0,
						pathD: "M 0 0 L 0 40",
						color: "#22c55e",
						opacity: "1",
						startMarker: "disc",
						endMarker: "arrow"
					}
				],
				{ minSafeX: 0, maxSafeX: 400 }
			);
			renderer.attachInteractionRoot(sizerRoot);
			const hitbox = svg.children[3].children[0];
			hitStack = [hitbox];

			// 1. Normal Mode (.more-arrows-connection-mode absent): pointerover, touch, and click are ignored cleanly
			const normalClick = sizerRoot.dispatchEvent({ type: "click", target: hitbox, clientX: 10, clientY: 10 });
			assert.equal(normalClick.defaultPrevented, false);
			assert.equal(selections.length, 0);

			// 2. Enter Connection Mode (.more-arrows-connection-mode present):
			viewRoot.classList.add("more-arrows-connection-mode");

			// Desktop mousedown prevents caret/focus race on arrow hit
			const md = sizerRoot.dispatchEvent({ type: "mousedown", button: 0, target: hitbox, clientX: 10, clientY: 10 });
			assert.equal(md.defaultPrevented, true);
			assert.equal(md.propagationStopped, true);

			// Touch scroll (> 10px touchmove) NEVER calls preventDefault on touchstart or touchend and does NOT select
			const tsScroll = sizerRoot.dispatchEvent({
				type: "touchstart",
				touches: [{ identifier: 1, clientX: 10, clientY: 10 }]
			});
			assert.equal(tsScroll.defaultPrevented, false);
			sizerRoot.dispatchEvent({
				type: "touchmove",
				touches: [{ identifier: 1, clientX: 10, clientY: 36 }]
			});
			const teScroll = sizerRoot.dispatchEvent({
				type: "touchend",
				target: hitbox,
				changedTouches: [{ identifier: 1, clientX: 10, clientY: 36 }]
			});
			assert.equal(teScroll.defaultPrevented, false);
			assert.equal(selections.length, 0);

			// Stationary short tap (< 350ms, <= 10px): touchstart unprevented, touchend selects & suppresses duplicate synthetic click
			const tsTap = sizerRoot.dispatchEvent({
				type: "touchstart",
				touches: [{ identifier: 2, clientX: 10, clientY: 20 }]
			});
			assert.equal(tsTap.defaultPrevented, false);
			const teTap = sizerRoot.dispatchEvent({
				type: "touchend",
				target: hitbox,
				changedTouches: [{ identifier: 2, clientX: 12, clientY: 21 }]
			});
			assert.equal(teTap.defaultPrevented, true);
			assert.equal(teTap.propagationStopped, true);
			assert.equal(selections.length, 1);

			// Subsequent synthetic click within 450ms is consumed without double-toggling selection
			const synClick = sizerRoot.dispatchEvent({ type: "click", target: hitbox, clientX: 12, clientY: 21 });
			assert.equal(synClick.defaultPrevented, true);
			assert.equal(selections.length, 1);

			// Detach / destroy cleans up every listener attached to root and svg
			assert.ok(sizerRoot.listenerCount() >= 9);
			renderer.destroy();
			assert.equal(sizerRoot.listenerCount(), 0);
			assert.equal(svg.listenerCount(), 0);
		} finally {
			globalThis.document = prevDoc;
		}
	});
});

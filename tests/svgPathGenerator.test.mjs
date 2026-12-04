import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { loadTsModule } from "./helpers/loadTsModule.mjs";

const {
	assignMarginTracks,
	buildMarginArrowPath,
	buildStraightArrowPath,
	buildDiagonalArrowPath
} = await loadTsModule("src/svgPathGenerator.ts");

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

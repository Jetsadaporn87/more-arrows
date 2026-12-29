import { DiagonalArrowStyle } from "./settings";
import { OffscreenPosition } from "./utils";

export interface Point {
	x: number;
	y: number;
}

export interface Rect {
	left: number;
	top: number;
	right: number;
	bottom: number;
	width: number;
	height: number;
}

export interface GeneratedArrowPath {
	routePoints?: readonly Point[];
	d: string;
	labelPoint: Point;
	segmentDx?: number;
	segmentDy?: number;
}

export interface MarginPathOptions {
	minSafeX: number;
	track: number;
	startOffscreen: OffscreenPosition;
	endOffscreen: OffscreenPosition;
}

/** One bracket spanning all visible fragments of a note annotation. */
export function buildNoteBrace(x: number, top: number, bottom: number): string | null {
	if (![x, top, bottom].every(Number.isFinite) || bottom - top < 6) return null;
	const mid = (top + bottom) / 2;
	const r = Math.min(5, (bottom - top) / 4);
	return [
		`M ${fmt(x)} ${fmt(top)} q ${r} 0 ${r} ${r}`,
		`V ${fmt(mid - r)} q 0 ${r} ${r} ${r}`,
		`q -${r} 0 -${r} ${r} V ${fmt(bottom - r)} q 0 ${r} -${r} ${r}`
	].join(" ");
}

interface MarginBranch {
	groupKey: string;
	startPoint: Point;
	endPoint: Point;
	startOffscreen: OffscreenPosition;
	endOffscreen: OffscreenPosition;
}

// Branches sharing a visual row would otherwise draw identical paths and hitboxes.
// Retain the source trunk and each branch's identity; fan tips only within that row.
export function marginBranchTips(items: MarginBranch[]): Map<MarginBranch, Point> {
	const rows = new Map<string, MarginBranch[]>();
	for (const item of items) {
		if (item.startOffscreen || item.endOffscreen) continue;
		const key = JSON.stringify([item.groupKey, Math.round(item.startPoint.y), Math.round(item.endPoint.y)]);
		const group = rows.get(key) ?? [];
		group.push(item);
		rows.set(key, group);
	}
	const tips = new Map<MarginBranch, Point>();
	for (const group of rows.values()) {
		if (group.length < 2) continue;
		const first = group[0];
		const dy = first.endPoint.y - first.startPoint.y;
		if (Math.abs(dy) < 12) continue;
		group.forEach((item, i) => {
			const shift = Math.sign(dy) * (i / (group.length - 1) - 0.5) * 9;
			tips.set(item, { x: item.endPoint.x, y: item.endPoint.y + shift });
		});
	}
	return tips;
}

export interface MarginTrackItem {
	key: string;
	minY: number;
	maxY: number;
	explicitTrack?: number;
}

export interface DiagonalRouteInput {
	startRect: Rect;
	endRect: Rect;
	startLineRect: Rect | null;
	endLineRect: Rect | null;
	contentRight: number;
	maxSafeX: number;
	style: DiagonalArrowStyle;
	startIsBox?: boolean;
	endIsBox?: boolean;
	multiIndex?: number;
	multiCount?: number;
	hasInterveningLine?: boolean;
	startHasTextToRight?: boolean;
	endHasTextToRight?: boolean;
}

function fmt(value: number): string {
	return Number(value.toFixed(2)).toString();
}

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

function quadMidpoint(p0: Point, ctrl: Point, p1: Point): Point {
	return {
		x: 0.25 * p0.x + 0.5 * ctrl.x + 0.25 * p1.x,
		y: 0.25 * p0.y + 0.5 * ctrl.y + 0.25 * p1.y
	};
}

function cubicMidpoint(p0: Point, c1: Point, c2: Point, p1: Point): Point {
	return {
		x: 0.125 * p0.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * p1.x,
		y: 0.125 * p0.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * p1.y
	};
}

/**
 * Convert a polyline into a path with rounded quadratic Bezier corners.
 * Clamps each corner radius to 45% of its adjacent segments so corners never overshoot.
 */
export function buildRoundedPolylinePath(points: Point[], maxRadius: number): string | null {
	if (points.length < 2) return null;

	const filtered: Point[] = [points[0]];
	for (let i = 1; i < points.length; i++) {
		const prev = filtered[filtered.length - 1];
		const curr = points[i];
		if (Math.hypot(curr.x - prev.x, curr.y - prev.y) >= 0.5) {
			filtered.push(curr);
		} else if (i === points.length - 1 && filtered.length > 1) {
			filtered[filtered.length - 1] = curr;
		}
	}

	if (filtered.length < 2) return null;
	if (filtered.length === 2) {
		return `M ${fmt(filtered[0].x)} ${fmt(filtered[0].y)} L ${fmt(filtered[1].x)} ${fmt(filtered[1].y)}`;
	}

	const cmds: string[] = [`M ${fmt(filtered[0].x)} ${fmt(filtered[0].y)}`];
	for (let i = 1; i < filtered.length - 1; i++) {
		const prev = filtered[i - 1];
		const curr = filtered[i];
		const next = filtered[i + 1];

		const dx1 = curr.x - prev.x;
		const dy1 = curr.y - prev.y;
		const len1 = Math.hypot(dx1, dy1);

		const dx2 = next.x - curr.x;
		const dy2 = next.y - curr.y;
		const len2 = Math.hypot(dx2, dy2);

		if (len1 < 0.5 || len2 < 0.5) {
			cmds.push(`L ${fmt(curr.x)} ${fmt(curr.y)}`);
			continue;
		}

		const r = Math.max(0, Math.min(maxRadius, len1 * 0.45, len2 * 0.45));
		if (r < 0.5) {
			cmds.push(`L ${fmt(curr.x)} ${fmt(curr.y)}`);
			continue;
		}

		const entryX = curr.x - (dx1 / len1) * r;
		const entryY = curr.y - (dy1 / len1) * r;
		const exitX = curr.x + (dx2 / len2) * r;
		const exitY = curr.y + (dy2 / len2) * r;

		cmds.push(`L ${fmt(entryX)} ${fmt(entryY)}`);
		cmds.push(`Q ${fmt(curr.x)} ${fmt(curr.y)} ${fmt(exitX)} ${fmt(exitY)}`);
	}

	const last = filtered[filtered.length - 1];
	cmds.push(`L ${fmt(last.x)} ${fmt(last.y)}`);
	return cmds.join(" ");
}

/**
 * Assign non-overlapping tracks (0..30) to visible margin arrows using interval graph coloring.
 * Explicit tracks are reserved first; auto items (explicitTrack === undefined) are sorted
 * top-to-bottom (shorter span first on ties) so inner lanes stay closer to text.
 */
export function assignMarginTracks(
	items: MarginTrackItem[],
	availableGutter: number
): Map<string, number> {
	const result = new Map<string, number>();
	if (items.length === 0) return result;

	const PAD = 8;
	const MAX_TRACK = 30;
	const step = availableGutter >= 60 ? 3 : 5;
	const placed: Array<{ track: number; minY: number; maxY: number }> = [];

	const intervalsOverlap = (aMin: number, aMax: number, bMin: number, bMax: number): boolean =>
		aMin <= bMax && bMin <= aMax;

	const overlapAmount = (aMin: number, aMax: number, bMin: number, bMax: number): number =>
		Math.max(0, Math.min(aMax, bMax) - Math.max(aMin, bMin));

	const autoItems: MarginTrackItem[] = [];
	for (const item of items) {
		if (item.explicitTrack !== undefined) {
			const track = clamp(Math.round(item.explicitTrack), 0, MAX_TRACK);
			const lo = Math.min(item.minY, item.maxY) - PAD;
			const hi = Math.max(item.minY, item.maxY) + PAD;
			result.set(item.key, track);
			placed.push({ track, minY: lo, maxY: hi });
		} else {
			autoItems.push(item);
		}
	}

	autoItems.sort((a, b) => {
		const aMin = Math.min(a.minY, a.maxY);
		const bMin = Math.min(b.minY, b.maxY);
		if (Math.abs(aMin - bMin) > 0.5) {
			return aMin - bMin;
		}
		const aSpan = Math.abs(a.maxY - a.minY);
		const bSpan = Math.abs(b.maxY - b.minY);
		if (Math.abs(aSpan - bSpan) > 0.5) {
			return aSpan - bSpan;
		}
		return a.key.localeCompare(b.key);
	});

	const candidates: number[] = [];
	for (let t = 0; t <= MAX_TRACK; t += step) {
		candidates.push(t);
	}

	for (const item of autoItems) {
		const lo = Math.min(item.minY, item.maxY) - PAD;
		const hi = Math.max(item.minY, item.maxY) + PAD;

		let chosenTrack: number | null = null;
		for (const candidate of candidates) {
			const conflicts = placed.some(
				(p) => Math.abs(candidate - p.track) < step && intervalsOverlap(lo, hi, p.minY, p.maxY)
			);
			if (!conflicts) {
				chosenTrack = candidate;
				break;
			}
		}

		if (chosenTrack === null) {
			let bestTrack = candidates[0];
			let bestScore = Infinity;
			for (const candidate of candidates) {
				let score = 0;
				for (const p of placed) {
					if (Math.abs(candidate - p.track) < step) {
						score += overlapAmount(lo, hi, p.minY, p.maxY);
					}
				}
				if (score < bestScore) {
					bestScore = score;
					bestTrack = candidate;
				}
			}
			chosenTrack = bestTrack;
		}

		result.set(item.key, chosenTrack);
		placed.push({ track: chosenTrack, minY: lo, maxY: hi });
	}

	return result;
}

/**
 * Build an adaptive margin arrow path in SVG container coordinates.
 * Constrains trunk depth and corner radius to the available left gutter so
 * rounded corners never overshoot back into note text on narrow mobile screens.
 */
export function buildMarginArrowPath(
	start: Point,
	end: Point,
	options: MarginPathOptions
): GeneratedArrowPath | null {
	const clampedTrack = clamp(options.track, 0, 30);
	const anchorX = Math.min(start.x, end.x);
	const availableGutter = Math.max(0, anchorX - options.minSafeX);

	let desiredDepth: number;
	if (availableGutter >= 60) {
		desiredDepth = 18 + clampedTrack * 3.5;
	} else {
		const minDepth = Math.min(14, availableGutter * 0.55);
		desiredDepth = minDepth + (clampedTrack / 30) * Math.max(0, availableGutter - minDepth);
	}

	// Invariant: trunkX must never exceed anchorX (prevents arms reversing off-screen to the left)
	const trunkX = Math.min(anchorX, Math.max(options.minSafeX, anchorX - desiredDepth));
	const h1 = Math.max(0, start.x - trunkX);
	const h2 = Math.max(0, end.x - trunkX);
	const dy = end.y - start.y;
	const v = Math.abs(dy);
	const dirY = dy >= 0 ? 1 : -1;

	if (v < 0.5 && h1 < 0.5 && h2 < 0.5) {
		return null;
	}

	const preferredRadius = availableGutter >= 60
		? Math.min(20, 12 + clampedTrack * 0.3)
		: Math.min(9, availableGutter * 0.4);

	const r1 = Math.max(0, Math.min(preferredRadius, h1 * 0.8, v * 0.45));
	const r2 = Math.max(0, Math.min(preferredRadius, h2 * 0.8, v * 0.45));

	const startOff = options.startOffscreen !== 0;
	const endOff = options.endOffscreen !== 0;
	const labelPoint: Point = { x: trunkX, y: (start.y + end.y) / 2 };

	if (startOff && endOff) {
		return {
			d: `M ${fmt(trunkX)} ${fmt(start.y)} L ${fmt(trunkX)} ${fmt(end.y)}`,
			labelPoint
		};
	}

	if (startOff) {
		const cornerY = end.y - dirY * r2;
		return {
			d: [
				`M ${fmt(trunkX)} ${fmt(start.y)}`,
				`L ${fmt(trunkX)} ${fmt(cornerY)}`,
				`Q ${fmt(trunkX)} ${fmt(end.y)} ${fmt(trunkX + r2)} ${fmt(end.y)}`,
				`L ${fmt(end.x)} ${fmt(end.y)}`
			].join(" "),
			labelPoint
		};
	}

	if (endOff) {
		const cornerY = start.y + dirY * r1;
		return {
			d: [
				`M ${fmt(start.x)} ${fmt(start.y)}`,
				`L ${fmt(trunkX + r1)} ${fmt(start.y)}`,
				`Q ${fmt(trunkX)} ${fmt(start.y)} ${fmt(trunkX)} ${fmt(cornerY)}`,
				`L ${fmt(trunkX)} ${fmt(end.y)}`
			].join(" "),
			labelPoint
		};
	}

	return {
		d: [
			`M ${fmt(start.x)} ${fmt(start.y)}`,
			`L ${fmt(trunkX + r1)} ${fmt(start.y)}`,
			`Q ${fmt(trunkX)} ${fmt(start.y)} ${fmt(trunkX)} ${fmt(start.y + dirY * r1)}`,
			`L ${fmt(trunkX)} ${fmt(end.y - dirY * r2)}`,
			`Q ${fmt(trunkX)} ${fmt(end.y)} ${fmt(trunkX + r2)} ${fmt(end.y)}`,
			`L ${fmt(end.x)} ${fmt(end.y)}`
		].join(" "),
		labelPoint
	};
}

/**
 * Compute perimeter-trimmed start and end points for direct straight/arc arrows
 * so arrowheads land cleanly on the outer rim of dots (●) or box borders.
 */
export function computeTrimmedStraightEndpoints(
	startRect: Rect,
	endRect: Rect,
	startIsBox = false,
	endIsBox = false
): { start: Point; end: Point } | null {
	const startCx = startRect.left + startRect.width / 2;
	const startCy = startRect.top + startRect.height / 2;
	const endCx = endRect.left + endRect.width / 2;
	const endCy = endRect.top + endRect.height / 2;

	const dx = endCx - startCx;
	const dy = endCy - startCy;
	if (Math.hypot(dx, dy) < 2) {
		return null;
	}

	const verticallySeparated = Math.abs(dy) >= 12;
	const isTargetBelow = dy >= 0;
	const isTargetRight = dx >= 0;

	let sAnchor: Point;
	if (startIsBox) {
		sAnchor = verticallySeparated
			? { x: startCx, y: isTargetBelow ? startRect.bottom + 3.5 : startRect.top - 3.5 }
			: { x: isTargetRight ? startRect.right + 3.5 : startRect.left - 3.5, y: startCy };
	} else {
		sAnchor = { x: startCx, y: startCy };
	}

	let eAnchor: Point;
	if (endIsBox) {
		eAnchor = verticallySeparated
			? { x: endCx, y: isTargetBelow ? endRect.top - 3.5 : endRect.bottom + 3.5 }
			: { x: isTargetRight ? endRect.left - 3.5 : endRect.right + 3.5, y: endCy };
	} else {
		eAnchor = { x: endCx, y: endCy };
	}

	const adx = eAnchor.x - sAnchor.x;
	const ady = eAnchor.y - sAnchor.y;
	const dist = Math.hypot(adx, ady);
	if (dist < 2) {
		return null;
	}

	const ux = adx / dist;
	const uy = ady / dist;

	if (!startIsBox) {
		const startRadius = Math.min(startRect.width / 2, 5.5);
		const trimS = Math.min(startRadius + 3.5, dist * 0.35);
		sAnchor = { x: sAnchor.x + ux * trimS, y: sAnchor.y + uy * trimS };
	}

	if (!endIsBox) {
		const endRadius = Math.min(endRect.width / 2, 5.5);
		const trimE = Math.min(endRadius + 3.5, dist * 0.35);
		eAnchor = { x: eAnchor.x - ux * trimE, y: eAnchor.y - uy * trimE };
	}

	if (Math.hypot(eAnchor.x - sAnchor.x, eAnchor.y - sAnchor.y) < 2) {
		return null;
	}

	return { start: sAnchor, end: eAnchor };
}

/**
 * Build a straight line SVG path trimmed to outer element perimeters.
 */
export function buildStraightArrowPath(
	startRect: Rect,
	endRect: Rect,
	startIsBox = false,
	endIsBox = false
): GeneratedArrowPath | null {
	const pts = computeTrimmedStraightEndpoints(startRect, endRect, startIsBox, endIsBox);
	if (!pts) return null;
	return {
		d: `M ${fmt(pts.start.x)} ${fmt(pts.start.y)} L ${fmt(pts.end.x)} ${fmt(pts.end.y)}`,
		labelPoint: {
			x: (pts.start.x + pts.end.x) / 2,
			y: (pts.start.y + pts.end.y) / 2
		},
		segmentDx: pts.end.x - pts.start.x,
		segmentDy: pts.end.y - pts.start.y
	};
}

export interface RoutingBounds {
	contentLeft: number;
	contentRight: number;
	minSafeX: number;
	maxSafeX: number;
}

// Parametric segment clipping. Include clearance for the stroke and rounded bends.
function crossesText(a: Point, b: Point, rows: readonly Rect[]): boolean {
	for (const r of rows) {
		const l = r.left - 2, h = r.right + 2, top = r.top - 2, bottom = r.bottom + 2;
		if (Math.max(a.x,b.x) < l || Math.min(a.x,b.x) > h ||
			Math.max(a.y,b.y) < top || Math.min(a.y,b.y) > bottom) continue;
		if (a.x === b.x || a.y === b.y) return true;
		const x1 = (l-a.x)/(b.x-a.x), x2 = (h-a.x)/(b.x-a.x);
		const y1 = (top-a.y)/(b.y-a.y), y2 = (bottom-a.y)/(b.y-a.y);
		if (Math.max(0, Math.min(x1,x2), Math.min(y1,y2)) <=
			Math.min(1, Math.max(x1,x2), Math.max(y1,y2))) return true;
	}
	return false;
}

/** In document order. Branch indices belong to the host, never to geometric sorting. */
export interface SharedBranchPath {
	trunk: GeneratedArrowPath;
	arms: GeneratedArrowPath[];
	// Split-direction trees have a second subpath starting at the source stem.
	crossbar?: Point[];
}

export interface ListTarget {
	bullet: Point;
	radius: number;
	dot: Point;
	dotWidth: number;
	lineHeight: number;
}

export type BranchPort =
	| { kind: "margin"; start: Point; end: Point; lane: number; listTarget?: ListTarget }
	| { kind: "inline" | "fluid"; start: Rect; end: Rect };

// Approach a leading dot from above-left. Keep the whole marker clear of
// the bullet, including its rear fins and the ~2px overhang beyond refX.
function listApproach(port: Extract<BranchPort, {kind: "margin"}>, bounds: RoutingBounds) {
	const t = port.listTarget;
	if (!t) return;
	const { bullet, radius, dot, dotWidth, lineHeight } = t;
	const y = port.end.y;
	const rise = radius + 6;
	const gap = dotWidth / 2 + 3.5;
	const tip = { x: dot.x - 0.8 * gap, y: dot.y - 0.6 * gap };
	const crest = { x: bullet.x, y: bullet.y - rise };
	const entry = { x: bullet.x - 15, y };
	const control = tip.x - (tip.y - crest.y) * 4 / 3;
	if (Math.abs(y-dot.y) > 1 || Math.abs(y-bullet.y) > 2 ||
		entry.x < port.end.x || tip.x > bounds.maxSafeX ||
		tip.x - bullet.x < radius + 3 || control < bullet.x ||
		tip.y <= crest.y || dot.y - crest.y + 3 > lineHeight / 2) return;
	return {
		entry, crest, tip,
		d: ` C ${fmt(entry.x+7)} ${fmt(y)} ${fmt(crest.x-9)} ${fmt(crest.y)} ${fmt(crest.x)} ${fmt(crest.y)}` +
			` Q ${fmt(control)} ${fmt(crest.y)} ${fmt(tip.x)} ${fmt(tip.y)}`
	};
}

// Work in (along, across) coordinates so inline and margin trees have identical
// junction semantics. The stem owns the source marker. Each arm owns only its tip.
function branchTree(
	source: Point, tips: Point[], vertical: boolean, lane: number,
	bounds: RoutingBounds, obstacles: readonly Rect[]
): SharedBranchPath | null {
	const along = (p: Point) => vertical ? p.y : p.x;
	const across = (p: Point) => vertical ? p.x : p.y;
	const onLane = (v: number): Point => vertical ? { x: lane, y: v } : { x: v, y: lane };
	const anchors = [source, ...tips];
	const positions = anchors.map(along).sort((a,b) => a-b);
	const side = Math.sign(lane - across(source));
	if (!side || anchors.some(p => (lane - across(p)) * side < 5) ||
		positions.some((v,i) => i > 0 && v - positions[i-1] < 4)) return null;

	const first = positions[0], last = positions[positions.length-1], from = along(source);
	const middle = from > first && from < last;
	const stem = middle ? [source, onLane(from)] :
		[source, onLane(from), onLane(from === first ? last : first)];
	const segments = [stem, ...tips.map(t => [onLane(along(t)), t])];
	if (middle) segments.push([onLane(first), onLane(last)]);
	for (const points of segments) {
		for (let i=0; i<points.length; i++) {
			const p = points[i];
			if (!Number.isFinite(p.x) || !Number.isFinite(p.y) ||
				p.x < bounds.minSafeX || p.x > bounds.maxSafeX ||
				(i && crossesText(points[i-1],p,obstacles))) return null;
		}
	}
	// Bend each arm away from the source. End the rail at the last bend
	// on either side, so it never protrudes through the rounded corner.
	const railEnds = new Map<number, Point>();
	const arms = tips.map((tip,i) => {
		const v = along(tip), direction = Math.sign(v-from);
		const previous = positions[positions.indexOf(v)-direction];
		const r = Math.min(6, Math.abs(previous-v)/2, Math.abs(across(tip)-lane)-5);
		const entry = onLane(v-direction*r);
		const exit = vertical ? {x:lane-side*r,y:v} : {x:v,y:lane-side*r};
		const corner = onLane(v);
		const points = segments[i+1];
		// Keep the orthogonal turn if a rounded corner would cut into text.
		if (r < 0.5 || crossesText(entry,exit,obstacles)) {
			return { d: buildRoundedPolylinePath(points,0)!, labelPoint: tip, routePoints: points };
		}
		railEnds.set(v,entry);
		const d = `M ${fmt(entry.x)} ${fmt(entry.y)} Q ${fmt(corner.x)} ${fmt(corner.y)} ${fmt(exit.x)} ${fmt(exit.y)} L ${fmt(tip.x)} ${fmt(tip.y)}`;
		return { d, labelPoint: tip, routePoints: points };
	});
	const railEnd = (v: number) => railEnds.get(v) ?? onLane(v);
	if (!middle) stem[2] = railEnd(from === first ? last : first);
	const radius = Math.min(6, Math.abs(from === first ? positions[1]-first : last-positions[positions.length-2]) / 2);
	let d = buildRoundedPolylinePath(stem,radius);
	if (!d) return null;
	const crossbar = middle ? [railEnd(first),railEnd(last)] : undefined;
	if (crossbar) d += " " + buildRoundedPolylinePath(crossbar,0);
	return { trunk: { d, labelPoint: onLane((first+last)/2), routePoints: stem }, crossbar, arms };
}

export function buildSharedBranchPath(
	ports: readonly BranchPort[], bounds: RoutingBounds, rows: readonly Rect[]
): SharedBranchPath | null {
	if (ports.length < 2 || ports.length > 64) return null;
	const head = ports[0];
	if (head.kind === "margin") {
		const tips: Point[] = [];
		const approaches: ReturnType<typeof listApproach>[] = [];
		let lane = head.lane;
		let x = head.start.x;
		for (const port of ports) {
			if (port.kind !== "margin" || Math.abs(port.start.y-head.start.y) > 1) return null;
			const approach = listApproach(port,bounds);
			approaches.push(approach);
			tips.push(approach?.entry ?? port.end);
			lane = Math.min(lane,port.lane);
			x = Math.min(x,port.start.x);
		}
		const tree = branchTree({x,y:head.start.y},tips,true,lane,bounds,[]);
		if (!tree) return null;
		approaches.forEach((approach,i) => {
			if (!approach) return;
			const arm = tree.arms[i];
			arm.d += approach.d;
			arm.labelPoint = approach.tip;
			arm.routePoints = [...(arm.routePoints ?? []),approach.crest,approach.tip];
		});
		return tree;
	}
	const a = head.start, ends: Rect[] = [];
	for (const port of ports) {
		if (port.kind !== head.kind || port.start.left !== a.left || port.start.top !== a.top ||
			port.start.right !== a.right || port.start.bottom !== a.bottom) return null;
		ends.push(port.end);
	}
	const all = [a,...ends];
	const occupied = [...rows,...all];
	const cx = (r: Rect) => (r.left+r.right)/2;
	const cy = (r: Rect) => (r.top+r.bottom)/2;
	if (ends.every(r => Math.abs(cy(r)-cy(a)) < Math.min(r.height,a.height)*0.55)) {
		for (const sign of [-1,1]) {
			const edge = (r: Rect) => sign < 0 ? r.top : r.bottom;
			const port = (r: Rect) => ({x:cx(r),y:edge(r)+sign*3});
			for (const depth of [16,12]) {
				const lane = sign * (Math.max(...all.map(r => sign*edge(r))) + depth);
				const tree = branchTree(port(a), ends.map(port), false, lane, bounds, occupied);
				if (tree) return tree;
			}
		}
	} else if (head.kind === "fluid") {
		// Point-to-point references can share a right gutter only with clear exits.
		const port = (r: Rect) => ({x:r.right+3,y:cy(r)});
		// Keep the rail near the group even in a wide pane. Move it out
		// only for obstacles intersecting the rail between the endpoint rows.
		const top = Math.min(...all.map(cy)), bottom = Math.max(...all.map(cy));
		let lane = Math.min(bounds.maxSafeX,Math.max(...all.map(r => r.right))+40);
		for (const row of rows.filter(r => r.bottom >= top-2 && r.top <= bottom+2).sort((a,b) => a.left-b.left)) {
			if (row.left > lane+2) break;
			if (row.right >= lane-2) lane = Math.min(bounds.maxSafeX,row.right+8);
		}
		return branchTree(port(a),ends.map(port),true,lane,bounds,occupied);
	}
	return null;
}

/** A null result retains the host's existing direct/track path. Never change endpoint order. */
export function routeBoxPair(
	a: Rect, b: Rect, bounds: RoutingBounds, rows: readonly Rect[], margin: boolean, branch = 0
): GeneratedArrowPath | null {
	const ax = (a.left+a.right)/2, bx = (b.left+b.right)/2;
	const ay = (a.top+a.bottom)/2, by = (b.top+b.bottom)/2;
	const sameRow = Math.abs(ay-by) < Math.min(a.height,b.height) * 0.55;
	if (margin && !sameRow) return null;
	const direct = computeTrimmedStraightEndpoints(a,b,true,true);
	const clearDirect = !margin && direct && !crossesText(direct.start,direct.end,rows);
	if (clearDirect && (sameRow || Math.abs(bx-ax) < Math.max(60,4*Math.abs(direct.end.y-direct.start.y)))) return null;
	const occupied = [a,b,...rows];
	const lift = 13 + Math.min(branch,3)*4;
	let best: GeneratedArrowPath | null = null;
	let cost = Infinity;
	const consider = (points: Point[]) => {
		let length = 0, longest = 0;
		let labelPoint = points[0];
		for (let i=1; i<points.length; i++) {
			const p = points[i-1], q = points[i];
			const distance = Math.hypot(q.x-p.x,q.y-p.y);
			if (distance < 1 || Math.min(p.x,q.x) < bounds.minSafeX ||
				Math.max(p.x,q.x) > bounds.maxSafeX || crossesText(p,q,occupied)) return;
			length += distance;
			if (distance > longest) {
				longest = distance;
				labelPoint = { x: (p.x+q.x)/2, y: (p.y+q.y)/2 };
			}
		}
		const score = length + points.length*3;
		if (score >= cost) return;
		const d = buildRoundedPolylinePath(points, 5);
		if (d) { best = {d,labelPoint,routePoints:points}; cost = score; }
	};
	if (clearDirect) {
		// A shallow direct line points along the box edge. Center a short
		// dogleg between facing edges, keeping 3px of padding and at least
		// 6px for the marker at either end. Keep the direct path if blocked.
		const sign = by > ay ? 1 : -1;
		const sy = sign > 0 ? a.bottom : a.top;
		const ty = sign > 0 ? b.top : b.bottom;
		const gap = (ty-sy)*sign;
		if (gap >= 18) {
			const rail = (sy+ty)/2;
			consider([{x:ax,y:sy+sign*3},{x:ax,y:rail},{x:bx,y:rail},{x:bx,y:ty-sign*3}]);
		}
		return best;
	}
	if (sameRow) {
		for (const sign of branch % 2 ? [1,-1] : [-1,1]) {
			const sy = sign < 0 ? a.top : a.bottom;
			const ty = sign < 0 ? b.top : b.bottom;
			for (const height of [lift, 10]) {
				const rail = (sign < 0 ? Math.min(sy,ty) : Math.max(sy,ty)) + sign*height;
				consider([{x:ax,y:sy+sign*3},{x:ax,y:rail},{x:bx,y:rail},{x:bx,y:ty+sign*3}]);
				if (best) return best;
			}
		}
	}
	// Each endpoint may leave sideways or via the free space above/below its visual row.
	for (const side of [-1,1]) {
		const x = side < 0 ? Math.max(bounds.minSafeX,Math.min(bounds.contentLeft,a.left,b.left)-16) :
			Math.min(bounds.maxSafeX,Math.max(bounds.contentRight,a.right,b.right)+16);
		const ports = (r: Rect, cx: number, cy: number) => [
			[{x:side < 0 ? r.left-3 : r.right+3,y:cy},{x,y:cy}],
			[{x:cx,y:r.top-3},{x:cx,y:r.top-lift},{x,y:r.top-lift}],
			[{x:cx,y:r.bottom+3},{x:cx,y:r.bottom+lift},{x,y:r.bottom+lift}],
			[{x:cx,y:r.top-3},{x:cx,y:r.top-10},{x,y:r.top-10}],
			[{x:cx,y:r.bottom+3},{x:cx,y:r.bottom+10},{x,y:r.bottom+10}]
		].filter(ps => (x-ps[0].x)*side >= 7 && ps.every((p,i) => !i || !crossesText(ps[i-1],p,occupied)));
		const starts = ports(a,ax,ay), ends = ports(b,bx,by);
		for (const s of starts) for (const t of ends) {
			if (Math.abs(s[s.length-1].y-t[t.length-1].y) < 8) continue;
			consider([...s,...t.slice().reverse()]);
		}
	}
	return best;
}

/**
 * Build a diagonal arrow SVG path that attaches cleanly to element perimeters,
 * confines short-hop curves to the inter-paragraph gap, and routes multi-line jumps
 * through a right-edge bypass channel so lines do not cut across intervening text.
 */
export function buildDiagonalArrowPath(input: DiagonalRouteInput): GeneratedArrowPath | null {
	if (input.style === "straight") {
		return buildStraightArrowPath(input.startRect, input.endRect, input.startIsBox, input.endIsBox);
	}

	const multiCount = input.multiCount ?? 1;
	const multiIndex = input.multiIndex ?? 0;

	if (input.style === "arc") {
		const pts = computeTrimmedStraightEndpoints(
			input.startRect,
			input.endRect,
			input.startIsBox,
			input.endIsBox
		);
		if (!pts) return null;

		const dx = pts.end.x - pts.start.x;
		const dy = pts.end.y - pts.start.y;
		const dist = Math.hypot(dx, dy);
		if (dist < 2) return null;

		const spreadSign = multiCount > 1 && multiIndex % 2 === 1 ? -1 : 1;
		const curve = Math.min(dist * 0.16, 32) * spreadSign;
		const ctrl: Point = {
			x: (pts.start.x + pts.end.x) / 2 + (-dy / dist) * curve,
			y: (pts.start.y + pts.end.y) / 2 + (dx / dist) * curve
		};
		return {
			d: `M ${fmt(pts.start.x)} ${fmt(pts.start.y)} Q ${fmt(ctrl.x)} ${fmt(ctrl.y)} ${fmt(pts.end.x)} ${fmt(pts.end.y)}`,
			labelPoint: quadMidpoint(pts.start, ctrl, pts.end)
		};
	}

	const startCx = input.startRect.left + input.startRect.width / 2;
	const startCy = input.startRect.top + input.startRect.height / 2;
	const endCx = input.endRect.left + input.endRect.width / 2;
	const endCy = input.endRect.top + input.endRect.height / 2;
	const dx = endCx - startCx;
	const dy = endCy - startCy;

	if (Math.hypot(dx, dy) < 2) {
		return null;
	}

	// Case 1: Same visual line (non-box dots) -> gentle arc above the line
	if (Math.abs(dy) < 12 && !input.startIsBox && !input.endIsBox) {
		const startPt: Point = { x: startCx, y: input.startRect.top - 3 };
		const endPt: Point = { x: endCx, y: input.endRect.top - 3 };
		const lift = Math.min(Math.max(10, Math.abs(dx) * 0.12), 20);
		const ctrl: Point = {
			x: (startPt.x + endPt.x) / 2,
			y: Math.min(startPt.y, endPt.y) - lift
		};
		return {
			d: `M ${fmt(startPt.x)} ${fmt(startPt.y)} Q ${fmt(ctrl.x)} ${fmt(ctrl.y)} ${fmt(endPt.x)} ${fmt(endPt.y)}`,
			labelPoint: quadMidpoint(startPt, ctrl, endPt)
		};
	}

	const isTargetBelow = endCy >= startCy;
	const topRect = isTargetBelow ? input.startRect : input.endRect;
	const bottomRect = isTargetBelow ? input.endRect : input.startRect;
	const topLine = isTargetBelow ? input.startLineRect : input.endLineRect;
	const bottomLine = isTargetBelow ? input.endLineRect : input.startLineRect;

	const verticalGap = bottomRect.top - topRect.bottom;
	const hasWrappedBelowTop = topLine !== null && (topLine.bottom - topRect.bottom) > 10;
	const hasWrappedAboveBottom = bottomLine !== null && (bottomRect.top - bottomLine.top) > 10;
	const hasInterveningText =
		hasWrappedBelowTop ||
		hasWrappedAboveBottom ||
		input.hasInterveningLine === true ||
		(input.hasInterveningLine === undefined && verticalGap > 28);

	// Case 2: Adjacent lines/paragraphs with open whitespace gap -> confine curve strictly inside gap
	if (!hasInterveningText) {
		const startRimY = input.startIsBox
			? (isTargetBelow ? input.startRect.bottom + 3.5 : input.startRect.top - 3.5)
			: (() => {
				const r = Math.min(input.startRect.width / 2, 5.5);
				return isTargetBelow ? startCy + r + 3.5 : startCy - r - 3.5;
			})();
		const endRimY = input.endIsBox
			? (isTargetBelow ? input.endRect.top - 3.5 : input.endRect.bottom + 3.5)
			: (() => {
				const r = Math.min(input.endRect.width / 2, 5.5);
				return isTargetBelow ? endCy - r - 3.5 : endCy + r + 3.5;
			})();

		const startPt: Point = { x: startCx, y: startRimY };
		const endPt: Point = { x: endCx, y: endRimY };

		const minY = Math.min(startPt.y, endPt.y);
		const maxY = Math.max(startPt.y, endPt.y);
		if (maxY - minY < 2) {
			return buildStraightArrowPath(input.startRect, input.endRect, input.startIsBox, input.endIsBox);
		}

		const stagger = multiCount > 1 ? (multiIndex - (multiCount - 1) / 2) * 3.5 : 0;
		const midY = clamp(startPt.y + (endPt.y - startPt.y) * 0.5 + stagger, minY + 1, maxY - 1);

		if (input.style === "magnet") {
			const ctrl: Point = { x: startPt.x, y: midY };
			return {
				d: `M ${fmt(startPt.x)} ${fmt(startPt.y)} Q ${fmt(ctrl.x)} ${fmt(ctrl.y)}, ${fmt(endPt.x)} ${fmt(endPt.y)}`,
				labelPoint: quadMidpoint(startPt, ctrl, endPt)
			};
		}
		const halfY = Math.max(1, Math.abs(endPt.y - startPt.y) / 2);
		const spanDx = endPt.x - startPt.x;
		const pullX = Math.sign(spanDx) * Math.min(Math.abs(spanDx) * 0.22, halfY * 1.6);
		const c1: Point = { x: startPt.x + pullX, y: midY };
		const c2: Point = { x: endPt.x - pullX, y: midY };
		return {
			d: `M ${fmt(startPt.x)} ${fmt(startPt.y)} C ${fmt(c1.x)} ${fmt(c1.y)}, ${fmt(c2.x)} ${fmt(c2.y)}, ${fmt(endPt.x)} ${fmt(endPt.y)}`,
			labelPoint: cubicMidpoint(startPt, c1, c2, endPt)
		};
	}

	// Case 3: Intervening text exists -> route cleanly along a right-edge bypass channel
	const rightGutter = Math.max(6, input.maxSafeX - input.contentRight);
	const minRouteX = input.contentRight + 5;
	let routeX: number;
	if (multiCount > 1) {
		const usableSpan = Math.max(0, input.maxSafeX - minRouteX);
		const laneStep = usableSpan >= 5 * (multiCount - 1)
			? Math.min(6, Math.max(5, usableSpan / (multiCount - 1)))
			: Math.max(3, usableSpan / Math.max(1, multiCount - 1));
		const totalSpread = laneStep * (multiCount - 1);
		let baseLane = Math.max(minRouteX, Math.min(input.contentRight + 6, input.maxSafeX - totalSpread));
		const clearAnchorX = Math.max(input.startRect.right + 8, input.endRect.right + 8);
		if (clearAnchorX <= input.maxSafeX - totalSpread) {
			baseLane = Math.max(baseLane, clearAnchorX);
		}
		routeX = Math.min(input.maxSafeX, baseLane + multiIndex * laneStep);
	} else {
		const baseLane = input.contentRight + Math.min(7, rightGutter * 0.5);
		routeX = Math.min(input.maxSafeX, Math.max(baseLane, minRouteX));
		const clearAnchorX = Math.max(input.startRect.right + 8, input.endRect.right + 8);
		if (clearAnchorX <= input.maxSafeX) {
			routeX = Math.max(routeX, clearAnchorX);
		}
	}

	const buildBypassAnchor = (
		rect: Rect,
		lineRect: Rect | null,
		isBox: boolean,
		hasTextToRight: boolean | undefined,
		preferDown: boolean,
		isStart: boolean
	): { pts: Point[]; railY: number } => {
		const cx = rect.left + rect.width / 2;
		const cy = rect.top + rect.height / 2;
		const edgePad = isBox ? 3.5 : 3;
		const nearRightEdge = input.contentRight - rect.right < 28;
		const canExitRight =
			(hasTextToRight !== undefined ? !hasTextToRight : nearRightEdge) &&
			rect.right + edgePad + 2 <= routeX;

		if (canExitRight) {
			const anchorPt: Point = { x: rect.right + edgePad, y: cy };
			const railPt: Point = { x: routeX, y: cy };
			return {
				pts: isStart ? [anchorPt, railPt] : [railPt, anchorPt],
				railY: cy
			};
		}

		const hasWrappedAbove = lineRect !== null && (rect.top - lineRect.top) > 10;
		const hasWrappedBelow = lineRect !== null && (lineRect.bottom - rect.bottom) > 10;
		const multiOffset = isStart && multiCount > 1 ? multiIndex * 3 : 0;

		let goDown: boolean;
		if (preferDown) {
			if (!hasWrappedBelow) {
				goDown = true;
			} else if (!hasWrappedAbove) {
				goDown = false;
			} else {
				goDown = true;
			}
		} else {
			if (!hasWrappedAbove) {
				goDown = false;
			} else if (!hasWrappedBelow) {
				goDown = true;
			} else {
				goDown = false;
			}
		}

		let edgeY: number;
		let gapY: number;
		if (goDown) {
			edgeY = rect.bottom + edgePad;
			const rawGap = !hasWrappedBelow && lineRect !== null
				? lineRect.bottom + 4 + multiOffset
				: rect.bottom + 4 + multiOffset;
			gapY = Math.max(rawGap, edgeY + (isStart ? 3 : 7));
		} else {
			edgeY = rect.top - edgePad;
			const rawGap = !hasWrappedAbove && lineRect !== null
				? lineRect.top - 4 - multiOffset
				: rect.top - 4 - multiOffset;
			gapY = Math.min(rawGap, edgeY - (isStart ? 3 : 7));
		}

		const edgePt: Point = { x: cx, y: edgeY };
		const cornerPt: Point = { x: cx, y: gapY };
		const railPt: Point = { x: routeX, y: gapY };

		return {
			pts: isStart ? [edgePt, cornerPt, railPt] : [railPt, cornerPt, edgePt],
			railY: gapY
		};
	};

	const startBypass = buildBypassAnchor(
		input.startRect,
		input.startLineRect,
		Boolean(input.startIsBox),
		input.startHasTextToRight,
		isTargetBelow,
		true
	);
	const endBypass = buildBypassAnchor(
		input.endRect,
		input.endLineRect,
		Boolean(input.endIsBox),
		input.endHasTextToRight,
		!isTargetBelow,
		false
	);

	const points: Point[] = [...startBypass.pts, ...endBypass.pts];
	const bypassStartY = startBypass.railY;
	const bypassEndY = endBypass.railY;

	const d = buildRoundedPolylinePath(points, 7);
	if (!d) return null;

	return {
		d,
		labelPoint: {
			x: routeX,
			y: (bypassStartY + bypassEndY) / 2
		}
	};
}

export interface LogicalBoxGeometryOptions {
	padX?: number;
	padY?: number;
	minLeft?: number;
	maxRight?: number;
	avoidRects?: Rect[];
}

export interface LogicalBoxGeometry {
	/** One merged, padded box per visual line (with vertical collision prevention). */
	lineRects: Rect[];
	/** Union bounding rect across all merged visual line rects. */
	boundsRect: Rect;
}

/**
 * Merges fragmented inline DOM client rects belonging to a single logical box endpoint
 * into one unified box per visual line, separating visual line wraps cleanly and avoiding
 * overlap with task-list checkboxes (`minLeft`) or consecutive wrapped-line strokes.
 */
export function computeLogicalBoxGeometry(
	fragmentRects: Rect[],
	options?: LogicalBoxGeometryOptions
): LogicalBoxGeometry | null {
	const valid = fragmentRects.filter(
		(r) =>
			Number.isFinite(r.left) &&
			Number.isFinite(r.top) &&
			Number.isFinite(r.right) &&
			Number.isFinite(r.bottom) &&
			r.width >= 0.5 &&
			r.height >= 0.5
	);
	if (valid.length === 0) return null;

	const sorted = [...valid].sort((a, b) => a.top - b.top || a.left - b.left);
	const rawLines: Rect[] = [];

	for (const r of sorted) {
		const rHeight = r.bottom - r.top;
		const rMidY = (r.top + r.bottom) / 2;
		let matched: Rect | null = null;

		for (const g of rawLines) {
			const gHeight = g.bottom - g.top;
			const gMidY = (g.top + g.bottom) / 2;
			const overlapY = Math.min(g.bottom, r.bottom) - Math.max(g.top, r.top);
			const minHeight = Math.min(gHeight, rHeight);
			if (
				overlapY >= minHeight * 0.35 ||
				Math.abs(gMidY - rMidY) <= Math.max(4, minHeight * 0.45)
			) {
				matched = g;
				break;
			}
		}

		if (matched) {
			matched.left = Math.min(matched.left, r.left);
			matched.top = Math.min(matched.top, r.top);
			matched.right = Math.max(matched.right, r.right);
			matched.bottom = Math.max(matched.bottom, r.bottom);
			matched.width = matched.right - matched.left;
			matched.height = matched.bottom - matched.top;
		} else {
			rawLines.push({
				left: r.left,
				top: r.top,
				right: r.right,
				bottom: r.bottom,
				width: r.right - r.left,
				height: rHeight
			});
		}
	}

	rawLines.sort((a, b) => a.top - b.top || a.left - b.left);

	const padX = options?.padX ?? 2.5;
	const padY = options?.padY ?? 1.5;

	const lineRects: Rect[] = rawLines.map((g) => {
		const top = g.top - padY;
		const bottom = g.bottom + padY;
		const rawLeft = g.left - padX;
		const rawRight = g.right + padX;
		let left = options?.minLeft !== undefined ? Math.max(options.minLeft, rawLeft) : rawLeft;
		let right = options?.maxRight !== undefined ? Math.min(options.maxRight, rawRight) : rawRight;

		if (options?.avoidRects) {
			for (const avoid of options.avoidRects) {
				if (top < avoid.bottom && bottom > avoid.top && left < avoid.right + 2 && right > avoid.left) {
					left = Math.max(left, avoid.right + 2);
				}
			}
		}

		if (right < left + 2) {
			left = Math.min(g.left, options?.maxRight !== undefined ? options.maxRight - 2 : g.left);
			right = Math.max(left + 2, options?.maxRight !== undefined ? Math.min(options.maxRight, g.right) : g.right);
		}

		return {
			left,
			top,
			right,
			bottom,
			width: Math.max(2, right - left),
			height: Math.max(2, bottom - top)
		};
	});

	for (let i = 1; i < lineRects.length; i++) {
		const prev = lineRects[i - 1];
		const curr = lineRects[i];
		if (prev.bottom > curr.top - 1) {
			const mid = (prev.bottom + curr.top) / 2;
			prev.bottom = Math.max(prev.top + 1, mid - 0.5);
			prev.height = prev.bottom - prev.top;
			curr.top = Math.min(curr.bottom - 1, mid + 0.5);
			curr.height = curr.bottom - curr.top;
		}
	}

	let minLeft = Infinity;
	let minTop = Infinity;
	let maxRight = -Infinity;
	let maxBottom = -Infinity;
	for (const r of lineRects) {
		if (r.left < minLeft) minLeft = r.left;
		if (r.top < minTop) minTop = r.top;
		if (r.right > maxRight) maxRight = r.right;
		if (r.bottom > maxBottom) maxBottom = r.bottom;
	}

	return {
		lineRects,
		boundsRect: {
			left: minLeft,
			top: minTop,
			right: maxRight,
			bottom: maxBottom,
			width: Math.max(0, maxRight - minLeft),
			height: Math.max(0, maxBottom - minTop)
		}
	};
}

/**
 * Selects the best anchor rect for a potentially multi-line logical box endpoint.
 * For directional straight/diagonal routes, selects the visual line closest to `referenceY`;
 * otherwise returns the union bounds rect.
 */
export function resolveBoxAnchorRect(
	geometry: LogicalBoxGeometry,
	referenceY?: number | null
): Rect {
	if (geometry.lineRects.length === 1) {
		return geometry.lineRects[0];
	}
	if (referenceY === undefined || referenceY === null || !Number.isFinite(referenceY)) {
		return geometry.boundsRect;
	}

	let best = geometry.lineRects[0];
	let bestDist = Infinity;
	for (const rect of geometry.lineRects) {
		const midY = (rect.top + rect.bottom) / 2;
		const dist = Math.abs(midY - referenceY);
		if (dist < bestDist) {
			bestDist = dist;
			best = rect;
		}
	}
	return best;
}

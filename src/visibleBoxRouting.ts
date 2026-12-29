import type { ArrowRenderSpec } from "./svgOverlayRenderer";
import {
	BranchPort,
	ListTarget,
	SharedBranchPath,
	buildSharedBranchPath,
	buildRoundedPolylinePath,
	Point,
	GeneratedArrowPath,
	LogicalBoxGeometry,
	Rect,
	resolveBoxAnchorRect,
	routeBoxPair,
	RoutingBounds,
} from "./svgPathGenerator";

// Obsidian draws the bullet with ::after. The span itself can have zero
// width in Reading View. Only cross empty indentation before a leading dot.
export function measureListTarget(el: HTMLElement | null, origin: {left: number; top: number}): ListTarget | undefined {
	if (!el?.classList?.contains("arrow-identifier-prettified-circle")) return;
	const row = el.closest(".cm-line,li");
	const marker = row?.querySelector(".list-bullet");
	if (!row || !marker || marker.closest(".cm-line,li") !== row ||
		row.matches(".task-list-item,.HyperMD-task-line") || !(marker.compareDocumentPosition(el) & 4)) return;
	const prefix = el.ownerDocument.createRange();
	prefix.setStartAfter(marker);
	prefix.setEndBefore(el);
	if (prefix.toString().replace(/[\s\u200b]/g,"") ||
		Array.from(row.querySelectorAll("input,img:not(.cm-widgetBuffer),.internal-embed")).some(
			node => node.closest(".cm-line,li") === row && prefix.intersectsNode(node))) return;
	const style = el.ownerDocument.defaultView?.getComputedStyle(marker,"::after");
	if (!style || style.transform !== "none") return;
	const w = parseFloat(style.width), h = parseFloat(style.height);
	const left = parseFloat(style.left), top = parseFloat(style.top);
	if (![w,h,left,top].every(Number.isFinite) || Math.min(w,h) < 1) return;
	const b = marker.getBoundingClientRect(), d = el.getBoundingClientRect();
	if (d.width < 8 || d.height < 1 || b.height < 1 || b.left >= d.left) return;
	return {
		bullet: {x:b.left+left+w/2-origin.left, y:b.top+top+h/2-origin.top},
		radius: Math.max(w,h)/2,
		dot: {x:d.left+d.width/2-origin.left, y:d.top+d.height/2-origin.top},
		dotWidth: d.width, lineHeight: b.height
	};
}

// Lazy per frame. Read each rendered text fragment at most once across all visible branches.
// A virtualized host with incomplete measurements must keep its legacy path.
export function visibleBoxRouter(
	root: HTMLElement,
	origin: RoutingBounds & { left: number; top: number },
	enabled = false,
	shared = true,
) {
	const stats = { hits: 0, solves: 0 };
	const previous = enabled ? frames.get(root) : undefined;
	const current: Frame = new Map();
	const pending = new Map<string, [Rect, Rect]>();
	const lanes: Rect[] = [];
	const boxLanes = new Map<string, readonly Point[]>();
	const ports = new Map<string, BranchPort>();
	const priorTrees = enabled && shared ? trees.get(root) : undefined;
	const nextTrees = new Map<string, TreeEntry>();
	function share(key: string, port: BranchPort) {
		if (shared) ports.set(key, port);
	}
	function reuse(key: string, signature: string, compute: () => GeneratedArrowPath | null) {
		const last = previous?.get(key);
		const hit = last?.signature === signature;
		if (hit) stats.hits++;
		else stats.solves++;
		const path = hit ? last.path : compute();
		if (current.size < 128) current.set(key, { signature, path });
		return path;
	}
	let measured: Rect[] | null | undefined;
	let remaining = 32768;
	function measure(): Rect[] | null {
		const doc = root?.ownerDocument;
		if (!doc?.createTreeWalker || !doc.createRange) return null;
		const range = doc.createRange();
		if (!range.getClientRects) return null;
		const walker = doc.createTreeWalker(root, 4 /* SHOW_TEXT */);
		const rows: Rect[] = [];
		let nodes = 0;
		for (let n = walker.nextNode(); n; n = walker.nextNode()) {
			if (++nodes > 3000) return null;
			if (
				!n.parentElement ||
				n.parentElement.closest(
					"svg,style,script,.more-arrows-connect-pill,.more-arrows-connect-dock",
				)
			)
				continue;
			range.selectNodeContents(n);
			for (const r of Array.from(range.getClientRects())) {
				if (r.width < 0.5 || r.height < 1) continue;
				if (rows.length >= 2048) return null;
				rows.push({
					left: r.left - origin.left,
					right: r.right - origin.left,
					top: r.top - origin.top,
					bottom: r.bottom - origin.top,
					width: r.width,
					height: r.height,
				});
			}
		}
		return rows;
	}
	const boxes = (
		start: LogicalBoxGeometry,
		end: LogicalBoxGeometry,
		margin: boolean,
		branch: number,
		key: string,
		multi = false,
	): GeneratedArrowPath | null => {
		const a = resolveBoxAnchorRect(start, (end.boundsRect.top + end.boundsRect.bottom) / 2);
		const b = resolveBoxAnchorRect(end, (start.boundsRect.top + start.boundsRect.bottom) / 2);
		if (margin && Math.abs(a.top - b.top) > Math.max(a.height, b.height)) return null;
		if (measured === undefined) measured = measure();
		if (!measured || (remaining -= measured.length + 1) < 0) return null;
		const top = Math.min(a.top, b.top) - 32,
			bottom = Math.max(a.bottom, b.bottom) + 32;
		const local = measured.filter((r) => r.bottom >= top && r.top <= bottom);
		const draw = () => routeBoxPair(a, b, origin, local, margin, branch);
		if (multi && margin) share(key, {kind: "inline", start: a, end: b});
		if (!enabled) return draw();
		const path = reuse(
			"box:" + key,
			JSON.stringify([
				coords(a),
				coords(b),
				origin.minSafeX,
				origin.maxSafeX,
				origin.contentLeft,
				origin.contentRight,
				margin,
				branch,
				local.map(coords),
			]),
			draw,
		);
		if (path?.routePoints) boxLanes.set(key, path.routePoints);
		return path;
	};

	function queue(key: string, a: Rect, b: Rect, multi = false) {
		if (multi) share(key, {kind: "fluid", start: a, end: b});
		if (
			enabled &&
			pending.size < 128 &&
			Math.abs(a.top + a.bottom - b.top - b.bottom) < 24 &&
			Math.abs(a.left + a.right - b.left - b.right) > 64
		)
			pending.set(key, [a, b]);
	}

	function diagonal(key: string, generate: () => GeneratedArrowPath | null) {
		const pair = pending.get(key);
		if (!pair) return generate();
		// Fluid same-row arcs depend solely on the two endpoint rectangles.
		return reuse("arc:" + key, JSON.stringify(pair.map(coords)), generate);
	}

	// Only replace a complete set of eligible rendered branches. Missing, mixed
	// or obstructed ports leave the host's per-branch paths and hitboxes intact.
	function mergeBranches(specs: ArrowRenderSpec[], boxes: Array<{ rect: Rect }>) {
		const groups = new Map<string, ArrowRenderSpec[]>();
		for (const spec of specs) {
			const group = groups.get(spec.arrowId) ?? [];
			group.push(spec);
			groups.set(spec.arrowId,group);
		}
		for (const [id, group] of groups) {
			if (group.length < 2 || group.length > 64 || !group.every(s => ports.has(s.key))) continue;
			const ends = group.map(s => ports.get(s.key)!);
			let obstacles: Rect[] = [];
			if (ends[0].kind !== "margin") {
				if (measured === undefined) measured = measure();
				const work = (measured?.length ?? 0) + boxes.length + lanes.length + boxLanes.size * 6 + 1;
				if (!measured || (remaining -= work) < 0) continue;
				// Keep QA-10's reserved box rails, except the routes this tree would replace.
				const own = new Set(group.map(s => s.key));
				const foreign: Rect[] = [];
				for (const [key, points] of boxLanes) {
					if (!own.has(key)) reserve(points, foreign);
				}
				const rects = ends.flatMap(p => p.kind === "margin" ? [] : [p.start,p.end]);
				const top = Math.min(...rects.map(r => r.top))-22;
				const bottom = Math.max(...rects.map(r => r.bottom))+22;
				// Centerlines have zero thickness. Add 2 px before the path solver's
				// own 2 px clearance so neighbouring 2.5 px strokes stay distinct.
				const strokes = [...lanes, ...foreign].map(r => ({
					left: r.left - 2, right: r.right + 2, width: r.width + 4,
					top: r.top - 2, bottom: r.bottom + 2, height: r.height + 4
				}));
				obstacles = [...measured, ...boxes.map(b => b.rect), ...strokes]
					.filter(r => r.top <= bottom && r.bottom >= top);
			}
			const signature = JSON.stringify([origin.minSafeX,origin.maxSafeX,origin.contentRight,ends,obstacles.map(coords)]);
			const old = priorTrees?.get(id);
			const hit = old?.signature === signature;
			if (hit) stats.hits++;
			else stats.solves++;
			const tree = hit ? old.tree : buildSharedBranchPath(ends, origin, obstacles);
			if (enabled && nextTrees.size < 128) nextTrees.set(id, {signature,tree});
			if (!tree) continue;

			const first = group[0];
			// No branch attribute means group selection in the existing overlay.
			specs.push({
				...first,
				key: "trunk::" + id,
				branchIndex: undefined,
				pathD: tree.trunk.d,
				endMarker: null,
				labelPoint: tree.trunk.labelPoint,
				labelHint: ends[0].kind === "margin" ? {
					...first.labelHint,
					preferRight: tree.trunk.labelPoint.x - 6,
					maxRight: Math.min(...group.map(s => s.labelHint?.maxRight ?? origin.contentLeft-8))
				} : first.labelHint
			});
			if (tree.trunk.routePoints) reserve(tree.trunk.routePoints, lanes);
			if (tree.crossbar) reserve(tree.crossbar, lanes);
			group.forEach((spec,i) => {
				const arm = tree.arms[i];
				spec.pathD = arm.d;
				spec.startMarker = null;
				spec.label = undefined;
				spec.labelPoint = undefined;
				if (arm.routePoints) reserve(arm.routePoints,lanes);
				pending.delete(spec.key);
				boxLanes.delete(spec.key);
			});
		}
	}

	function finish(specs: ArrowRenderSpec[], boxSpecs: Array<{ rect: Rect }>) {
		if (ports.size > 1) mergeBranches(specs,boxSpecs);
		if (root && nextTrees.size) trees.set(root,nextTrees);
		else trees.delete(root);
		for (const points of boxLanes.values()) reserve(points,lanes);
		if (!enabled) {
			frames.delete(root);
			return;
		}
		if (pending.size && measured === undefined) measured = measure();
		if (measured && pending.size) {
			const obstacles = [...measured, ...boxSpecs.map((s) => s.rect)];
			for (const spec of specs) {
				const pair = pending.get(spec.key);
				if (!pair) continue;
				if ((remaining -= obstacles.length + lanes.length + 1) < 0) break;
				const [a, b] = pair;
				const left = Math.min(a.left, b.left) - 8,
					right = Math.max(a.right, b.right) + 8;
				const top = Math.min(a.top, b.top) - 32,
					bottom = Math.max(a.bottom, b.bottom) + 32;
				const nearby = (r: Rect) =>
					r.left <= right && r.right >= left && r.bottom >= top && r.top <= bottom;
				const text = obstacles.filter(nearby),
					taken = lanes.filter(nearby);
				const sig = JSON.stringify([coords(a), coords(b), text.map(coords), taken.map(coords)]);
				const path = reuse("point:" + spec.key, sig, () => pointRoute(a, b, text, taken));
				if (!path?.routePoints) {
					lanes.push(arcEnvelope(a, b));
					continue;
				}
				spec.pathD = path.d;
				spec.labelPoint = path.labelPoint;
				reserve(path.routePoints, lanes);
			}
		}
		if (root) frames.set(root, current);
	}
	return Object.assign(boxes, { queue, finish, diagonal, share, stats });
}

// Geometry only. A discarded editor root releases its last visible frame.
type TreeEntry = { signature: string; tree: SharedBranchPath | null };
const trees = new WeakMap<HTMLElement, Map<string, TreeEntry>>();
type Frame = Map<string, { signature: string; path: GeneratedArrowPath | null }>;
const frames = new WeakMap<HTMLElement, Frame>();
const coords = (r: Rect) => [r.left, r.top, r.right, r.bottom];

function segments(points: readonly Point[]): Rect[] {
	return points.slice(1).map((q, i) => {
		const p = points[i];
		return {
			left: Math.min(p.x, q.x),
			right: Math.max(p.x, q.x),
			top: Math.min(p.y, q.y),
			bottom: Math.max(p.y, q.y),
			width: Math.abs(p.x - q.x),
			height: Math.abs(p.y - q.y),
		};
	});
}
function reserve(points: readonly Point[], lanes: Rect[]) {
	lanes.push(...segments(points));
}
function close(a: Rect, b: Rect, p: number) {
	return a.left <= b.right + p && b.left <= a.right + p && a.top <= b.bottom + p && b.top <= a.bottom + p;
}

function arcEnvelope(a: Rect, b: Rect): Rect {
	const x = (a.left + a.right) / 2,
		u = (b.left + b.right) / 2;
	const top = Math.min(a.top, b.top) - 15,
		bottom = Math.max(a.top, b.top) - 3;
	return {
		left: Math.min(x, u),
		right: Math.max(x, u),
		top,
		bottom,
		width: Math.abs(x - u),
		height: bottom - top,
	};
}

// Keep the original arc where its conservative envelope is clear.
// Otherwise try short parallel lanes on both sides before falling back.
export function pointRoute(a: Rect, b: Rect, text: Rect[], taken: Rect[]): GeneratedArrowPath | null {
	const x = (a.left + a.right) / 2,
		u = (b.left + b.right) / 2;
	const top = Math.min(a.top, b.top),
		bottom = Math.max(a.bottom, b.bottom);
	const envelope = arcEnvelope(a, b);
	if (!taken.some((r) => close(envelope, r, 7)) && !text.some((r) => close(envelope, r, 2))) {
		return null;
	}
	for (const lift of [12, 17, 23, 9])
		for (const sign of [1, -1]) {
			const y = sign > 0 ? bottom + lift : top - lift;
			const points = [
				{ x, y: (sign > 0 ? a.bottom : a.top) + sign * 3 },
				{ x, y },
				{ x: u, y },
				{ x: u, y: (sign > 0 ? b.bottom : b.top) + sign * 3 },
			];
			if (
				segments(points).some(
					(s) => text.some((r) => close(s, r, 2)) || taken.some((r) => close(s, r, 6)),
				)
			)
				continue;
			const d = buildRoundedPolylinePath(points, 4);
			if (d) return { d, labelPoint: { x: (x + u) / 2, y }, routePoints: points };
		}
	return null;
}

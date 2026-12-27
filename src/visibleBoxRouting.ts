import {
	buildRoundedPolylinePath,
	Point,
	GeneratedArrowPath,
	LogicalBoxGeometry,
	Rect,
	resolveBoxAnchorRect,
	routeBoxPair,
	RoutingBounds,
} from "./svgPathGenerator";

// Lazy per frame. Read each rendered text fragment at most once across all visible branches.
// A virtualized host with incomplete measurements must keep its legacy path.
export function visibleBoxRouter(
	root: HTMLElement,
	origin: RoutingBounds & { left: number; top: number },
	enabled = false,
) {
	const stats = { hits: 0, solves: 0 };
	const previous = enabled ? frames.get(root) : undefined;
	const current: Frame = new Map();
	const pending = new Map<string, [Rect, Rect]>();
	const lanes: Rect[] = [];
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
		if (path?.routePoints) reserve(path.routePoints, lanes);
		return path;
	};

	function queue(key: string, a: Rect, b: Rect) {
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

	function finish(
		specs: Array<{ key: string; pathD: string; labelPoint?: Point }>,
		boxSpecs: Array<{ rect: Rect }>,
	) {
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
	return Object.assign(boxes, { queue, finish, diagonal, stats });
}

// Geometry only. A discarded editor root releases its last visible frame.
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

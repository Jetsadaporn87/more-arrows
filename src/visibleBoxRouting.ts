import { GeneratedArrowPath, LogicalBoxGeometry, Rect, resolveBoxAnchorRect, routeBoxPair, RoutingBounds } from "./svgPathGenerator";

// Lazy per frame. Read each rendered text fragment at most once across all visible branches.
// A virtualized host with incomplete measurements must keep its legacy path.
export function visibleBoxRouter(root: HTMLElement, origin: RoutingBounds & {left: number; top: number}) {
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
		for (let n=walker.nextNode(); n; n=walker.nextNode()) {
			if (++nodes > 3000) return null;
			if (!n.parentElement || n.parentElement.closest("svg,style,script,.more-arrows-connect-pill,.more-arrows-connect-dock")) continue;
			range.selectNodeContents(n);
			for (const r of Array.from(range.getClientRects())) {
				if (r.width < 0.5 || r.height < 1) continue;
				if (rows.length >= 2048) return null;
				rows.push({left:r.left-origin.left,right:r.right-origin.left,top:r.top-origin.top,
					bottom:r.bottom-origin.top,width:r.width,height:r.height});
			}
		}
		return rows;
	}
	return (start: LogicalBoxGeometry, end: LogicalBoxGeometry, margin: boolean, branch: number): GeneratedArrowPath | null => {
		const a=resolveBoxAnchorRect(start,(end.boundsRect.top+end.boundsRect.bottom)/2);
		const b=resolveBoxAnchorRect(end,(start.boundsRect.top+start.boundsRect.bottom)/2);
		if (margin && Math.abs(a.top-b.top) > Math.max(a.height,b.height)) return null;
		if (measured === undefined) measured = measure();
		if (!measured || (remaining -= measured.length + 1) < 0) return null;
		const top = Math.min(a.top,b.top)-32, bottom = Math.max(a.bottom,b.bottom)+32;
		return routeBoxPair(a,b,origin,measured.filter(r=>r.bottom>=top && r.top<=bottom),margin,branch);
	};
}

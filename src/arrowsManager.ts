import { EditorView } from "@codemirror/view";
import { foldedRanges } from "@codemirror/language";
import {
	ArrowIdentifierCollection,
	ArrowIdentifierPosData,
	ArrowLineStyle,
	MarkerKind,
	OffscreenPosition,
	colorToEffectiveColor,
	getEffectiveLabelOrientation,
	getStartEndMarkers,
	posToOffscreenPosition
} from "./utils";
import * as constants from "./consts";
import { getArrowConfigFromView } from "./arrowsConfig";
import { LabelOrientation } from "./settings";
import {
	GeneratedArrowPath,
	MarginTrackItem,
	Point,
	Rect,
	assignMarginTracks,
	buildDiagonalArrowPath,
	buildMarginArrowPath,
	buildStraightArrowPath
} from "./svgPathGenerator";
import { ArrowRenderSpec, LabelLayoutHint, SvgArrowEntry, SvgOverlayRenderer } from "./svgOverlayRenderer";

interface PendingMarginDraw {
	key: string;
	arrowId: string;
	groupKey: string;
	startPoint: Point;
	endPoint: Point;
	textLeft: number;
	explicitTrack?: number;
	startOffscreen: OffscreenPosition;
	endOffscreen: OffscreenPosition;
	color: string;
	opacity: string;
	lineStyle?: ArrowLineStyle;
	startMarker: MarkerKind | null;
	endMarker: MarkerKind | null;
	label?: string;
	labelOrientation: LabelOrientation;
}

export interface HostOrigin {
	left: number;
	top: number;
	minSafeX: number;
	maxSafeX: number;
	contentLeft: number;
	contentRight: number;
}

export interface ArrowsDebugSnapshot {
	hostClass: string;
	origin: HostOrigin | null;
	anchors: number;
	specs: number;
	focusedArrow: string | null;
}

export class ArrowsManager {
	private view: EditorView;
	private svgHost: HTMLElement;
	private renderer: SvgOverlayRenderer;
	private lastOrigin: HostOrigin | null = null;
	private lastSpecsCount = 0;
	private lastAnchorCount = 0;

	constructor(view: EditorView, svg: SVGSVGElement, svgHost: HTMLElement) {
		this.view = view;
		this.svgHost = svgHost;
		this.renderer = new SvgOverlayRenderer(svg);
		this.renderer.attachInteractionRoot(svgHost);
	}

	drawArrows(arrowIdentifierCollections: ArrowIdentifierCollection[]) {
		const origin = this.getHostOrigin();
		const config = getArrowConfigFromView(this.view);
		const specs: ArrowRenderSpec[] = [];
		const pendingMargins: PendingMarginDraw[] = [];
		const marginTrackGroups = new Map<string, MarginTrackItem>();
		let minAnchorX = Infinity;

		for (const collection of arrowIdentifierCollections) {
			const start = collection.start;
			if (!start) continue;
			if (this.isPosFolded(start.from)) continue;

			const startOffscreen = posToOffscreenPosition(this.view, start.from);
			const startEl = startOffscreen === 0 ? this.resolveOnscreenElement(start) : null;
			if (startOffscreen === 0 && !startEl) continue;

			const multiCount = collection.ends.length;
			for (let endIndex = 0; endIndex < multiCount; endIndex++) {
				const end = collection.ends[endIndex];
				if (this.isPosFolded(end.from)) continue;
				const endOffscreen = posToOffscreenPosition(this.view, end.to);

				// Both identifiers offscreen in the same direction -> not visible in viewport
				if (startOffscreen !== 0 && startOffscreen === endOffscreen) {
					continue;
				}

				const endEl = endOffscreen === 0 ? this.resolveOnscreenElement(end) : null;
				if (endOffscreen === 0 && !endEl) continue;

				const color = colorToEffectiveColor(start.arrowData.color, config);
				const { startMarker, endMarker } = getStartEndMarkers(
					start.arrowData.arrowArrowhead,
					end.arrowData.arrowArrowhead
				);

				const arrowType = start.arrowData.type || constants.MARGIN;
				const labelOrientation = getEffectiveLabelOrientation(start.arrowData, config);
				let generated: GeneratedArrowPath | null = null;
				let labelHint: LabelLayoutHint | undefined;
				const showStartMarker = startOffscreen === 0;
				const showEndMarker = endOffscreen === 0;

				if (arrowType === constants.DIAGONAL || arrowType === constants.STRAIGHT) {
					const startRect = this.getElementOrOffscreenRect(
						start,
						startEl,
						startOffscreen,
						false,
						origin
					);
					const endRect = this.getElementOrOffscreenRect(
						end,
						endEl,
						endOffscreen,
						true,
						origin
					);
					if (!startRect || !endRect) continue;

					if (arrowType === constants.STRAIGHT) {
						generated = buildStraightArrowPath(
							startRect,
							endRect,
							Boolean(start.arrowData.isBox),
							Boolean(end.arrowData.isBox)
						);
					} else {
						const startTargetEl = startOffscreen === 0 && startEl ? this.getTargetElement(startEl, start) : null;
						const endTargetEl = endOffscreen === 0 && endEl ? this.getTargetElement(endEl, end) : null;
						const startLineRect = startTargetEl ? this.getLineRect(startTargetEl, origin) : null;
						const endLineRect = endTargetEl ? this.getLineRect(endTargetEl, origin) : null;
						const hasInterveningLine =
							startOffscreen === 0 && endOffscreen === 0
								? this.hasInterveningContentLine(startTargetEl, endTargetEl)
								: undefined;
						const startHasTextToRight = startTargetEl
							? this.hasTextToRightOnSameVisualLine(startTargetEl)
							: undefined;
						const endHasTextToRight = endTargetEl
							? this.hasTextToRightOnSameVisualLine(endTargetEl)
							: undefined;
						generated = buildDiagonalArrowPath({
							startRect,
							endRect,
							startLineRect,
							endLineRect,
							contentRight: origin.contentRight,
							maxSafeX: origin.maxSafeX,
							style: config.diagonalArrowStyle,
							startIsBox: start.arrowData.isBox,
							endIsBox: end.arrowData.isBox,
							multiIndex: endIndex,
							multiCount: multiCount,
							hasInterveningLine,
							startHasTextToRight,
							endHasTextToRight
						});
					}
				} else {
					const anchors = this.resolveMarginAnchors(
						start,
						end,
						startEl,
						endEl,
						startOffscreen,
						endOffscreen,
						origin
					);
					if (!anchors) continue;

					const groupKey = collection.identifier;
					const lo = Math.min(anchors.startPoint.y, anchors.endPoint.y);
					const hi = Math.max(anchors.startPoint.y, anchors.endPoint.y);
					const existingGroup = marginTrackGroups.get(groupKey);
					if (existingGroup) {
						existingGroup.minY = Math.min(existingGroup.minY, lo);
						existingGroup.maxY = Math.max(existingGroup.maxY, hi);
					} else {
						marginTrackGroups.set(groupKey, {
							key: groupKey,
							minY: lo,
							maxY: hi,
							explicitTrack: start.arrowData.track
						});
					}
					minAnchorX = Math.min(minAnchorX, anchors.startPoint.x, anchors.endPoint.x);

					pendingMargins.push({
						key: `${collection.identifier}::${endIndex}`,
						arrowId: collection.identifier,
						groupKey,
						startPoint: anchors.startPoint,
						endPoint: anchors.endPoint,
						textLeft: anchors.textLeft,
						explicitTrack: start.arrowData.track,
						startOffscreen,
						endOffscreen,
						color,
						opacity: start.arrowData.opacity.toString(),
						lineStyle: start.arrowData.lineStyle,
						startMarker: showStartMarker ? startMarker : null,
						endMarker: showEndMarker ? endMarker : null,
						label: start.arrowData.label,
						labelOrientation
					});
					continue;
				}

				if (!generated) continue;

				if (!labelHint && (start.arrowData.label || generated.segmentDx !== undefined)) {
					labelHint = {
						orientation: labelOrientation,
						...(generated.segmentDx !== undefined && generated.segmentDy !== undefined
							? {
								segmentDx: generated.segmentDx,
								segmentDy: generated.segmentDy
							}
							: {})
					};
				}

				specs.push({
					key: `${collection.identifier}::${endIndex}`,
					arrowId: collection.identifier,
					pathD: generated.d,
					color,
					opacity: start.arrowData.opacity.toString(),
					lineStyle: start.arrowData.lineStyle,
					startMarker: showStartMarker ? startMarker : null,
					endMarker: showEndMarker ? endMarker : null,
					label: start.arrowData.label,
					labelPoint: generated.labelPoint,
					labelHint
				});
			}
		}

		// Pass 2: assign non-overlapping margin lanes and generate margin SVG paths
		if (pendingMargins.length > 0) {
			const availableGutter = Number.isFinite(minAnchorX)
				? Math.max(0, minAnchorX - origin.minSafeX)
				: 0;
			const trackMap = assignMarginTracks(Array.from(marginTrackGroups.values()), availableGutter);

			for (const item of pendingMargins) {
				const resolvedTrack = trackMap.get(item.groupKey) ?? item.explicitTrack ?? 0;
				const generated = buildMarginArrowPath(item.startPoint, item.endPoint, {
					minSafeX: origin.minSafeX,
					track: resolvedTrack,
					startOffscreen: item.startOffscreen,
					endOffscreen: item.endOffscreen
				});
				if (!generated) continue;

				specs.push({
					key: item.key,
					arrowId: item.arrowId,
					pathD: generated.d,
					color: item.color,
					opacity: item.opacity,
					lineStyle: item.lineStyle,
					startMarker: item.startMarker,
					endMarker: item.endMarker,
					label: item.label,
					labelPoint: generated.labelPoint,
					labelHint: {
						preferRight: generated.labelPoint.x - 6,
						maxRight: item.textLeft - 8,
						orientation: item.labelOrientation
					}
				});
			}
		}

		this.renderer.syncArrows(specs, {
			minSafeX: origin.minSafeX,
			maxSafeX: origin.maxSafeX
		});
		this.lastOrigin = origin;
		this.lastSpecsCount = specs.length;
		this.lastAnchorCount = arrowIdentifierCollections.reduce(
			(count, col) => count + (col.start ? 1 : 0) + col.ends.length,
			0
		);
	}

	getDebugSnapshot(): ArrowsDebugSnapshot {
		return {
			hostClass: this.svgHost.className,
			origin: this.lastOrigin,
			anchors: this.lastAnchorCount,
			specs: this.lastSpecsCount,
			focusedArrow: this.renderer.getFocusedArrow()
		};
	}

	removeAllArrows(arrows?: Map<string, SvgArrowEntry>) {
		this.renderer.removeAllArrows(arrows);
		if (!arrows) {
			this.lastSpecsCount = 0;
		}
	}

	destroy() {
		this.renderer.destroy();
	}

	private isPosFolded(pos: number): boolean {
		let folded = false;
		foldedRanges(this.view.state).between(pos, pos, (from, to) => {
			if (pos > from && pos <= to) {
				folded = true;
				return false;
			}
		});
		return folded;
	}

	private getHostOrigin(): HostOrigin {
		const hostRect = this.svgHost.getBoundingClientRect();
		const isScrollHost = this.svgHost === this.view.scrollDOM;
		const left = hostRect.left - (isScrollHost ? this.svgHost.scrollLeft : 0);
		const top = hostRect.top - (isScrollHost ? this.svgHost.scrollTop : 0);

		const scrollRect = this.view.scrollDOM.getBoundingClientRect();
		// Allow negative coordinates relative to .cm-sizer when .cm-scroller provides outer gutter
		const minSafeX = scrollRect.left - left + 5;
		const maxSafeX = scrollRect.right - left - 5;

		const contentRect = this.view.contentDOM.getBoundingClientRect();
		const cs = window.getComputedStyle(this.view.contentDOM);
		const padLeft = parseFloat(cs.paddingLeft) || 0;
		const padRight = parseFloat(cs.paddingRight) || 0;

		let contentLeft = contentRect.left + padLeft - left;
		let contentRight = contentRect.right - padRight - left;
		if (contentRight <= contentLeft) {
			contentLeft = contentRect.left - left;
			contentRight = contentRect.right - left;
		}

		// Measure true text column bounds once per frame from visible .cm-line elements
		// (handles Desktop Readable Line Length where .cm-content spans full width while .cm-line is centered)
		const lineBounds = this.measureVisibleLineColumnBounds(left);
		if (lineBounds) {
			contentLeft = lineBounds.left;
			contentRight = lineBounds.right;
		}

		return { left, top, minSafeX, maxSafeX, contentLeft, contentRight };
	}

	private measureVisibleLineColumnBounds(originLeft: number): { left: number; right: number } | null {
		const allLines = Array.from(this.view.contentDOM.querySelectorAll(".cm-line"));
		if (allLines.length === 0) return null;

		const measureSet = (candidates: Element[]): { left: number; right: number } | null => {
			let minLeft = Infinity;
			let maxRight = -Infinity;

			for (const node of candidates) {
				if (!(node instanceof HTMLElement)) continue;
				const rect = node.getBoundingClientRect();
				if (rect.width <= 0) continue;

				const lineCs = window.getComputedStyle(node);
				const linePadLeft = parseFloat(lineCs.paddingLeft) || 0;
				const linePadRight = parseFloat(lineCs.paddingRight) || 0;

				const lineLeft = rect.left + linePadLeft - originLeft;
				const lineRight = rect.right - linePadRight - originLeft;
				if (lineRight <= lineLeft) continue;

				if (lineLeft < minLeft) minLeft = lineLeft;
				if (lineRight > maxRight) maxRight = lineRight;
			}

			if (!Number.isFinite(minLeft) || !Number.isFinite(maxRight) || maxRight <= minLeft) {
				return null;
			}
			return { left: minLeft, right: maxRight };
		};

		// Prefer standard non-indented lines first so list/quote indentation does not skew the text column
		const plainLines = allLines.filter(
			(el) =>
				el instanceof HTMLElement &&
				!el.classList.contains("HyperMD-list-line") &&
				!el.classList.contains("HyperMD-quote") &&
				!el.classList.contains("HyperMD-codeblock")
		);

		return measureSet(plainLines) ?? measureSet(allLines);
	}

	private domRectToSvgRect(rect: DOMRect, origin: HostOrigin): Rect {
		return {
			left: rect.left - origin.left,
			top: rect.top - origin.top,
			right: rect.right - origin.left,
			bottom: rect.bottom - origin.top,
			width: rect.width,
			height: rect.height
		};
	}

	private getFirstCmLine(): HTMLElement | null {
		return this.view.contentDOM.querySelector(".cm-line") as HTMLElement | null;
	}

	private getLastCmLine(): HTMLElement | null {
		const lines = this.view.contentDOM.querySelectorAll(".cm-line");
		if (lines.length === 0) return null;
		return lines[lines.length - 1] as HTMLElement;
	}

	private getLineLeft(el: HTMLElement | null, origin: HostOrigin): number | null {
		const lineEl = el?.closest(".cm-line");
		if (!(lineEl instanceof HTMLElement)) return null;
		const rect = lineEl.getBoundingClientRect();
		if (rect.width <= 0) return null;
		const padLeft = parseFloat(window.getComputedStyle(lineEl).paddingLeft) || 0;
		return rect.left + padLeft - origin.left;
	}

	private getLineRect(el: HTMLElement | null, origin: HostOrigin): Rect | null {
		const lineEl = el?.closest(".cm-line");
		if (!(lineEl instanceof HTMLElement)) return null;
		const rect = lineEl.getBoundingClientRect();
		if (rect.width <= 0 && rect.height <= 0) return null;
		return this.domRectToSvgRect(rect, origin);
	}

	private hasInterveningContentLine(startEl: HTMLElement | null, endEl: HTMLElement | null): boolean | undefined {
		const startLine = startEl?.closest(".cm-line");
		const endLine = endEl?.closest(".cm-line");
		if (!(startLine instanceof HTMLElement) || !(endLine instanceof HTMLElement)) {
			return undefined;
		}
		if (startLine === endLine) {
			return false;
		}
		const lines = Array.from(this.view.contentDOM.querySelectorAll(".cm-line"));
		const startIdx = lines.indexOf(startLine);
		const endIdx = lines.indexOf(endLine);
		if (startIdx === -1 || endIdx === -1) {
			return undefined;
		}
		const fromIdx = Math.min(startIdx, endIdx);
		const toIdx = Math.max(startIdx, endIdx);
		for (let i = fromIdx + 1; i < toIdx; i++) {
			const line = lines[i];
			if (line instanceof HTMLElement && (line.textContent ?? "").trim().length > 0) {
				return true;
			}
		}
		return false;
	}

	private hasTextToRightOnSameVisualLine(targetEl: HTMLElement): boolean | undefined {
		const lineEl = targetEl.closest(".cm-line");
		if (!(lineEl instanceof HTMLElement)) return undefined;
		const targetRect = targetEl.getBoundingClientRect();
		if (targetRect.width === 0 && targetRect.height === 0) return undefined;

		const targetMidY = targetRect.top + targetRect.height / 2;
		const walker = document.createTreeWalker(lineEl, NodeFilter.SHOW_TEXT);
		const range = document.createRange();
		let node: Node | null;

		while ((node = walker.nextNode())) {
			if (!(node instanceof Text)) continue;
			const relPos = targetEl.compareDocumentPosition(node);
			if (!(relPos & Node.DOCUMENT_POSITION_FOLLOWING) || (relPos & Node.DOCUMENT_POSITION_CONTAINED_BY)) {
				continue;
			}

			const text = node.nodeValue ?? "";
			const firstNonWs = text.search(/\S/);
			if (firstNonWs === -1) continue;
			const trimmedEnd = text.trimEnd().length;

			try {
				range.setStart(node, firstNonWs);
				range.setEnd(node, trimmedEnd);
				const rects = range.getClientRects();
				for (const r of Array.from(rects)) {
					if (r.width < 1 || r.height < 1) continue;
					if (r.top <= targetMidY + 2 && r.bottom >= targetMidY - 2 && r.left >= targetRect.right - 2) {
						return true;
					}
				}
			} catch {
				// Ignore transient DOM range errors
			}
		}

		return false;
	}

	private resolveOnscreenElement(arrow: ArrowIdentifierPosData): HTMLElement | null {
		const exact = this.view.contentDOM.querySelector(`[data-arrow-pos="${arrow.from}"]`);
		if (exact instanceof HTMLElement) {
			return exact;
		}

		try {
			const pos = Math.min(arrow.from + 1, this.view.state.doc.length);
			const { node, offset } = this.view.domAtPos(pos);

			let el: HTMLElement | null = null;
			if (node.nodeType === Node.TEXT_NODE) {
				el = node.parentElement;
			} else {
				const child = offset > 0 ? node.childNodes[offset - 1] : node.childNodes[0];
				if (child instanceof HTMLElement) {
					el = child;
				} else if (node instanceof HTMLElement) {
					el = node;
				} else {
					el = node.parentElement;
				}
			}

			return el;
		} catch {
			return null;
		}
	}

	private resolveOffscreenY(pos: number, offscreen: OffscreenPosition, originTop: number): number {
		try {
			const clampedPos = Math.max(0, Math.min(this.view.state.doc.length, pos));
			const block = this.view.lineBlockAt(clampedPos);
			const contentTop = this.view.contentDOM.getBoundingClientRect().top - originTop;
			return contentTop + block.top + block.height / 2;
		} catch {
			if (offscreen === -1) {
				const firstLine = this.getFirstCmLine();
				if (firstLine) {
					return firstLine.getBoundingClientRect().top - originTop;
				}
			} else {
				const lastLine = this.getLastCmLine();
				if (lastLine) {
					return lastLine.getBoundingClientRect().bottom - originTop;
				}
			}
			return this.view.contentDOM.getBoundingClientRect().top - originTop;
		}
	}

	private getTargetElement(el: HTMLElement, arrow: ArrowIdentifierPosData): HTMLElement {
		if (arrow.arrowData.isBox) {
			const boxEl = this.findBoxElement(el, arrow.from);
			if (boxEl) {
				return boxEl;
			}
		}
		return el;
	}

	private getTargetRect(el: HTMLElement, arrow: ArrowIdentifierPosData): DOMRect {
		return this.getTargetElement(el, arrow).getBoundingClientRect();
	}

	private getElementOrOffscreenRect(
		arrow: ArrowIdentifierPosData,
		el: HTMLElement | null,
		offscreen: OffscreenPosition,
		isEnd: boolean,
		origin: HostOrigin
	): Rect | null {
		if (offscreen === 0) {
			if (!el) return null;
			return this.domRectToSvgRect(this.getTargetRect(el, arrow), origin);
		}
		const pos = isEnd ? arrow.to : arrow.from;
		const y = this.resolveOffscreenY(pos, offscreen, origin.top);
		return {
			left: origin.contentLeft,
			top: y - 4,
			right: origin.contentLeft + 8,
			bottom: y + 4,
			width: 8,
			height: 8
		};
	}

	private resolveMarginAnchors(
		start: ArrowIdentifierPosData,
		end: ArrowIdentifierPosData,
		startEl: HTMLElement | null,
		endEl: HTMLElement | null,
		startOffscreen: OffscreenPosition,
		endOffscreen: OffscreenPosition,
		origin: HostOrigin
	): { startPoint: Point; endPoint: Point; textLeft: number } | null {
		const startLineLeft = startOffscreen === 0 ? this.getLineLeft(startEl, origin) : null;
		const endLineLeft = endOffscreen === 0 ? this.getLineLeft(endEl, origin) : null;
		let textLeft = origin.contentLeft;
		if (startLineLeft !== null) textLeft = Math.min(textLeft, startLineLeft);
		if (endLineLeft !== null) textLeft = Math.min(textLeft, endLineLeft);

		// Account for ~2px arrowhead tip overhang (refX=8.2) so tip stops cleanly ~6px before text
		const gutterWidth = Math.max(0, textLeft - origin.minSafeX);
		const maxMarginX = textLeft - 8;
		const anchorGap = gutterWidth >= 40 ? 10 : Math.max(8, Math.min(10, gutterWidth * 0.25));
		const marginX = Math.min(maxMarginX, Math.max(origin.minSafeX + 4, textLeft - anchorGap));

		let startY: number;
		if (startOffscreen !== 0) {
			startY = this.resolveOffscreenY(start.from, startOffscreen, origin.top);
		} else {
			if (!startEl) return null;
			const rect = this.getTargetRect(startEl, start);
			startY = rect.top - origin.top + rect.height / 2;
		}

		let endY: number;
		if (endOffscreen !== 0) {
			endY = this.resolveOffscreenY(end.to, endOffscreen, origin.top);
		} else {
			if (!endEl) return null;
			const rect = this.getTargetRect(endEl, end);
			endY = rect.top - origin.top + rect.height / 2;
		}

		return {
			startPoint: { x: marginX, y: startY },
			endPoint: { x: marginX, y: endY },
			textLeft
		};
	}

	findBoxElement(el: HTMLElement, arrowFrom?: number): HTMLElement | null {
		if (arrowFrom !== undefined) {
			const exactBox = this.view.contentDOM.querySelector(`[data-arrow-box-for="${arrowFrom}"]`);
			if (exactBox instanceof HTMLElement) {
				return exactBox;
			}
		}

		let current: HTMLElement | null = el;
		while (current && !current.hasClass("cm-line")) {
			if (current.hasClass(constants.ARROW_BOX_CLASS)) {
				return current;
			}
			current = current.parentElement;
		}

		const line = el.closest(".cm-line");
		if (!line) return null;

		const boxes = line.querySelectorAll(`.${constants.ARROW_BOX_CLASS}`);
		if (boxes.length === 0) return null;
		if (boxes.length === 1) return boxes[0] as HTMLElement;

		let closestBox: HTMLElement | null = null;
		let minDistance = Infinity;

		for (const box of Array.from(boxes)) {
			if (!(box instanceof HTMLElement)) continue;
			const distance = Math.abs(box.offsetLeft - el.offsetLeft);
			if (distance < minDistance) {
				minDistance = distance;
				closestBox = box;
			}
		}

		return closestBox;
	}
}

import { EditorView } from "@codemirror/view";
import {
	ArrowIdentifierCollection,
	ArrowIdentifierData,
	ArrowIdentifierPosData,
	OffscreenPosition,
	colorToEffectiveColor,
	getStartEndMarkers,
	posToOffscreenPosition
} from "./utils";
import * as constants from "./consts";
import { getArrowConfigFromView } from "./arrowsConfig";
import {
	GeneratedArrowPath,
	Point,
	Rect,
	buildDiagonalArrowPath,
	buildMarginArrowPath,
	buildStraightArrowPath
} from "./svgPathGenerator";
import { ArrowRenderSpec, SvgArrowEntry, SvgOverlayRenderer } from "./svgOverlayRenderer";

interface HostOrigin {
	left: number;
	top: number;
	minSafeX: number;
	maxSafeX: number;
	contentLeft: number;
	contentRight: number;
}

export class ArrowsManager {
	private view: EditorView;
	private svgHost: HTMLElement;
	private renderer: SvgOverlayRenderer;

	constructor(view: EditorView, svg: SVGSVGElement, svgHost: HTMLElement) {
		this.view = view;
		this.svgHost = svgHost;
		this.renderer = new SvgOverlayRenderer(svg);
	}

	drawArrows(arrowIdentifierCollections: ArrowIdentifierCollection[]) {
		const origin = this.getHostOrigin();
		const config = getArrowConfigFromView(this.view);
		const specs: ArrowRenderSpec[] = [];

		for (const collection of arrowIdentifierCollections) {
			const start = collection.start;
			if (!start) continue;

			const startOffscreen = posToOffscreenPosition(this.view, start.from);
			const startEl = startOffscreen === 0 ? this.resolveOnscreenElement(start) : null;
			if (startOffscreen === 0 && !startEl) continue;

			const multiCount = collection.ends.length;
			for (let endIndex = 0; endIndex < multiCount; endIndex++) {
				const end = collection.ends[endIndex];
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
				let generated: GeneratedArrowPath | null = null;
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
						const startLineRect = startOffscreen === 0 ? this.getLineRect(startEl, origin) : null;
						const endLineRect = endOffscreen === 0 ? this.getLineRect(endEl, origin) : null;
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
							multiCount: multiCount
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

					const track = start.arrowData.track ?? 0;
					generated = buildMarginArrowPath(anchors.startPoint, anchors.endPoint, {
						minSafeX: origin.minSafeX,
						track: track,
						startOffscreen: startOffscreen,
						endOffscreen: endOffscreen
					});
				}

				if (!generated) continue;

				specs.push({
					key: `${collection.identifier}::${endIndex}`,
					pathD: generated.d,
					color,
					opacity: start.arrowData.opacity.toString(),
					startMarker: showStartMarker ? startMarker : null,
					endMarker: showEndMarker ? endMarker : null,
					label: start.arrowData.label,
					labelPoint: generated.labelPoint
				});
			}
		}

		this.renderer.syncArrows(specs, {
			minSafeX: origin.minSafeX,
			maxSafeX: origin.maxSafeX
		});
	}

	removeAllArrows(arrows?: Map<string, SvgArrowEntry>) {
		this.renderer.removeAllArrows(arrows);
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

		return { left, top, minSafeX, maxSafeX, contentLeft, contentRight };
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
		return rect.left - origin.left;
	}

	private getLineRect(el: HTMLElement | null, origin: HostOrigin): Rect | null {
		const lineEl = el?.closest(".cm-line");
		if (!(lineEl instanceof HTMLElement)) return null;
		const rect = lineEl.getBoundingClientRect();
		if (rect.width <= 0 && rect.height <= 0) return null;
		return this.domRectToSvgRect(rect, origin);
	}

	private resolveOnscreenElement(arrow: ArrowIdentifierPosData): HTMLElement | null {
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

	private getTargetRect(el: HTMLElement, arrowData: ArrowIdentifierData): DOMRect {
		if (arrowData.isBox) {
			const boxEl = this.findBoxElement(el);
			if (boxEl) {
				return boxEl.getBoundingClientRect();
			}
		}
		return el.getBoundingClientRect();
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
			return this.domRectToSvgRect(this.getTargetRect(el, arrow.arrowData), origin);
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
	): { startPoint: Point; endPoint: Point } | null {
		let textLeft = origin.contentLeft;
		const startLineLeft = startOffscreen === 0 ? this.getLineLeft(startEl, origin) : null;
		const endLineLeft = endOffscreen === 0 ? this.getLineLeft(endEl, origin) : null;
		if (startLineLeft !== null) textLeft = Math.min(textLeft, startLineLeft);
		if (endLineLeft !== null) textLeft = Math.min(textLeft, endLineLeft);

		const gutterWidth = Math.max(0, textLeft - origin.minSafeX);
		const anchorGap = gutterWidth >= 40 ? 10 : Math.min(6, Math.max(3, gutterWidth * 0.22));
		const marginX = Math.max(origin.minSafeX + 4, textLeft - anchorGap);

		let startY: number;
		if (startOffscreen !== 0) {
			startY = this.resolveOffscreenY(start.from, startOffscreen, origin.top);
		} else {
			if (!startEl) return null;
			const rect = this.getTargetRect(startEl, start.arrowData);
			startY = start.arrowData.isBox
				? rect.bottom - origin.top
				: rect.top - origin.top + rect.height / 2;
		}

		let endY: number;
		if (endOffscreen !== 0) {
			endY = this.resolveOffscreenY(end.to, endOffscreen, origin.top);
		} else {
			if (!endEl) return null;
			const rect = this.getTargetRect(endEl, end.arrowData);
			endY = end.arrowData.isBox
				? rect.top - origin.top
				: rect.top - origin.top + rect.height / 2;
		}

		return {
			startPoint: { x: marginX, y: startY },
			endPoint: { x: marginX, y: endY }
		};
	}

	findBoxElement(el: HTMLElement): HTMLElement | null {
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

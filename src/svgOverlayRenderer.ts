import * as constants from "./consts";
import { LabelOrientation } from "./settings";
import { Point } from "./svgPathGenerator";
import { MarkerKind } from "./utils";

const SVG_NS = "http://www.w3.org/2000/svg";
let nextSvgInstanceId = 1;

export interface SvgArrowEntry {
	pathEl: SVGPathElement;
	labelEl?: SVGGElement;
	signature: string;
}

export interface LabelLayoutHint {
	/** Right-edge ceiling (e.g. textLeft - 8 for margin arrows) so pills do not overlap text when space permits. */
	maxRight?: number;
	/** Preferred right edge when placing a margin label to the left of trunkX (e.g. trunkX - 6). */
	preferRight?: number;
	/** Straight segment vector so short vertical arrows can place the pill beside the shaft instead of hiding it. */
	segmentDx?: number;
	segmentDy?: number;
	/** Text orientation for the label pill. */
	orientation?: LabelOrientation;
}

export interface ArrowRenderSpec {
	key: string;
	pathD: string;
	color: string;
	opacity: string;
	startMarker: MarkerKind | null;
	endMarker: MarkerKind | null;
	label?: string;
	labelPoint?: Point;
	labelHint?: LabelLayoutHint;
}

export interface OverlayHorizontalBounds {
	minSafeX: number;
	maxSafeX: number;
}

/**
 * Shared container-scoped SVG overlay renderer used by both Live Preview and Reading View.
 * Manages per-instance SVG <marker> definitions, arrow <path> elements, and pill labels.
 */
export class SvgOverlayRenderer {
	private defs: SVGDefsElement;
	private pathsLayer: SVGGElement;
	private labelsLayer: SVGGElement;
	private arrows: Map<string, SvgArrowEntry>;
	private markerCache: Map<string, string>;
	private instanceId: number;
	private markerCounter: number;

	constructor(svg: SVGSVGElement) {
		this.arrows = new Map();
		this.markerCache = new Map();
		this.instanceId = nextSvgInstanceId++;
		this.markerCounter = 0;

		this.defs = document.createElementNS(SVG_NS, "defs");
		this.pathsLayer = document.createElementNS(SVG_NS, "g");
		this.pathsLayer.classList.add("more-arrows-layer");

		this.labelsLayer = document.createElementNS(SVG_NS, "g");
		this.labelsLayer.classList.add("more-arrows-labels-layer");

		svg.appendChild(this.defs);
		svg.appendChild(this.pathsLayer);
		svg.appendChild(this.labelsLayer);
	}

	syncArrows(specs: ArrowRenderSpec[], bounds: OverlayHorizontalBounds) {
		const oldArrows = this.arrows;
		const newArrows = new Map<string, SvgArrowEntry>();

		for (const spec of specs) {
			const startMarkerId = spec.startMarker
				? this.ensureMarker(spec.startMarker === "arrow" ? "arrow-start" : "disc", spec.color)
				: "";
			const endMarkerId = spec.endMarker
				? this.ensureMarker(spec.endMarker === "arrow" ? "arrow-end" : "disc", spec.color)
				: "";

			const hintKey = spec.labelHint
				? [
					spec.labelHint.maxRight?.toFixed(1) ?? "",
					spec.labelHint.preferRight?.toFixed(1) ?? "",
					spec.labelHint.segmentDx?.toFixed(1) ?? "",
					spec.labelHint.segmentDy?.toFixed(1) ?? "",
					spec.labelHint.orientation ?? ""
				].join(",")
				: "";
			const labelKey = spec.label && spec.labelPoint
				? `${spec.label}@${spec.labelPoint.x.toFixed(1)},${spec.labelPoint.y.toFixed(1)}@${bounds.minSafeX.toFixed(0)},${bounds.maxSafeX.toFixed(0)}@${hintKey}`
				: "";
			const signature = [
				spec.pathD,
				spec.color,
				spec.opacity,
				startMarkerId,
				endMarkerId,
				labelKey
			].join("|");

			const existing = oldArrows.get(spec.key);
			if (existing) {
				oldArrows.delete(spec.key);
				if (existing.signature !== signature) {
					this.applyPathAttributes(
						existing.pathEl,
						spec.pathD,
						spec.color,
						spec.opacity,
						startMarkerId,
						endMarkerId
					);
					if (existing.labelEl) {
						existing.labelEl.remove();
						existing.labelEl = undefined;
					}
					if (spec.label && spec.labelPoint) {
						existing.labelEl = this.createLabelGroup(
							spec.label,
							spec.labelPoint,
							spec.color,
							spec.opacity,
							bounds,
							spec.labelHint
						);
					}
					existing.signature = signature;
				}
				newArrows.set(spec.key, existing);
			} else {
				const pathEl = document.createElementNS(SVG_NS, "path");
				pathEl.classList.add("more-arrows-path");
				this.applyPathAttributes(
					pathEl,
					spec.pathD,
					spec.color,
					spec.opacity,
					startMarkerId,
					endMarkerId
				);
				this.pathsLayer.appendChild(pathEl);

				const entry: SvgArrowEntry = { pathEl, signature };
				if (spec.label && spec.labelPoint) {
					entry.labelEl = this.createLabelGroup(
						spec.label,
						spec.labelPoint,
						spec.color,
						spec.opacity,
						bounds,
						spec.labelHint
					);
				}
				newArrows.set(spec.key, entry);
			}
		}

		this.removeAllArrows(oldArrows);
		this.arrows = newArrows;
	}

	removeAllArrows(arrows?: Map<string, SvgArrowEntry>) {
		const target = arrows ?? this.arrows;
		target.forEach((entry, key) => {
			entry.pathEl.remove();
			if (entry.labelEl) {
				entry.labelEl.remove();
			}
			target.delete(key);
		});

		if (!arrows) {
			this.defs.replaceChildren();
			this.markerCache.clear();
		}
	}

	private applyPathAttributes(
		pathEl: SVGPathElement,
		pathD: string,
		color: string,
		opacity: string,
		startMarkerId: string,
		endMarkerId: string
	) {
		pathEl.setAttribute("d", pathD);
		pathEl.setAttribute("fill", "none");
		pathEl.setAttribute("stroke", color);
		pathEl.setAttribute("stroke-width", constants.ARROW_STROKE_WIDTH.toString());
		pathEl.setAttribute("stroke-linecap", "round");
		pathEl.setAttribute("stroke-linejoin", "round");
		pathEl.style.opacity = opacity;

		if (startMarkerId) {
			pathEl.setAttribute("marker-start", `url(#${startMarkerId})`);
		} else {
			pathEl.removeAttribute("marker-start");
		}

		if (endMarkerId) {
			pathEl.setAttribute("marker-end", `url(#${endMarkerId})`);
		} else {
			pathEl.removeAttribute("marker-end");
		}
	}

	private createLabelGroup(
		label: string,
		point: Point,
		color: string,
		opacity: string,
		bounds: OverlayHorizontalBounds,
		hint?: LabelLayoutHint
	): SVGGElement {
		const group = document.createElementNS(SVG_NS, "g");
		group.classList.add(constants.ARROW_LABEL_CLASS);
		group.style.opacity = opacity;

		const rect = document.createElementNS(SVG_NS, "rect");
		rect.classList.add(constants.ARROW_LABEL_BG_CLASS);
		rect.setAttribute("rx", "4");
		rect.setAttribute("ry", "4");

		const text = document.createElementNS(SVG_NS, "text");
		text.classList.add(constants.ARROW_LABEL_TEXT_CLASS);
		text.setAttribute("text-anchor", "middle");
		text.setAttribute("dominant-baseline", "central");
		text.textContent = label;

		group.appendChild(rect);
		group.appendChild(text);
		this.labelsLayer.appendChild(group);

		// Measure text safely; fall back to a reasonable estimate if tab is hidden
		let textWidth = 0;
		let textHeight = 14;
		try {
			const bbox = text.getBBox();
			if (bbox.width > 0) {
				textWidth = bbox.width;
				textHeight = bbox.height || 14;
			}
		} catch {
			// Hidden SVG or detached view
		}
		if (textWidth <= 0) {
			textWidth = Math.max(24, label.length * 6.8);
		}

		const padX = 6;
		const padY = 2;
		const boxW = textWidth + padX * 2;
		const boxH = textHeight + padY * 2;
		const isVertical = hint?.orientation === "vertical";
		const visualW = isVertical ? boxH : boxW;
		const visualH = isVertical ? boxW : boxH;

		let cx = point.x;
		const minCx = bounds.minSafeX + visualW / 2;
		const maxCx = bounds.maxSafeX - visualW / 2;

		// Short near-vertical straight arrows: place pill beside the shaft so it doesn't hide the arrow
		if (hint?.segmentDx !== undefined && hint?.segmentDy !== undefined) {
			const segDist = Math.hypot(hint.segmentDx, hint.segmentDy);
			if (segDist < visualH + 18 && Math.abs(hint.segmentDx) < visualW * 0.6) {
				const rightCx = point.x + visualW / 2 + 8;
				const leftCx = point.x - visualW / 2 - 8;
				if (rightCx <= maxCx) {
					cx = rightCx;
				} else if (leftCx >= minCx) {
					cx = leftCx;
				}
			}
		}

		// Margin arrows:
		// - Vertical: stay centered on point.x (trunkX) while clamping within [minCx, maxRight - visualW / 2]
		// - Horizontal: align left of trunkX (or at most textLeft - 8) so horizontal text doesn't overlap paragraph
		if (isVertical) {
			if (hint?.maxRight !== undefined) {
				const upperCx = hint.maxRight - visualW / 2;
				cx = minCx <= upperCx ? Math.max(minCx, Math.min(cx, upperCx)) : minCx;
			}
		} else if (hint?.preferRight !== undefined) {
			const preferredCx = hint.preferRight - visualW / 2;
			const upperCx = hint.maxRight !== undefined ? hint.maxRight - visualW / 2 : maxCx;
			if (minCx <= upperCx) {
				cx = Math.max(minCx, Math.min(upperCx, preferredCx));
			} else {
				cx = minCx;
			}
		} else if (hint?.maxRight !== undefined) {
			const upperCx = hint.maxRight - visualW / 2;
			cx = minCx <= upperCx ? Math.min(cx, upperCx) : minCx;
		}

		if (minCx <= maxCx) {
			cx = Math.max(minCx, Math.min(maxCx, cx));
		}
		const cy = point.y;

		if (isVertical) {
			group.setAttribute("transform", `translate(${cx.toFixed(2)}, ${cy.toFixed(2)}) rotate(-90)`);
			rect.setAttribute("x", (-boxW / 2).toFixed(2));
			rect.setAttribute("y", (-boxH / 2).toFixed(2));
			rect.setAttribute("width", boxW.toFixed(2));
			rect.setAttribute("height", boxH.toFixed(2));

			text.setAttribute("x", "0");
			text.setAttribute("y", "0");
		} else {
			rect.setAttribute("x", (cx - boxW / 2).toFixed(2));
			rect.setAttribute("y", (cy - boxH / 2).toFixed(2));
			rect.setAttribute("width", boxW.toFixed(2));
			rect.setAttribute("height", boxH.toFixed(2));

			text.setAttribute("x", cx.toFixed(2));
			text.setAttribute("y", cy.toFixed(2));
		}

		return group;
	}

	private ensureMarker(kind: "arrow-start" | "arrow-end" | "disc", color: string): string {
		const cacheKey = `${kind}:${color}`;
		const cached = this.markerCache.get(cacheKey);
		if (cached) {
			return cached;
		}

		const markerId = `ma-${this.instanceId}-${++this.markerCounter}`;
		const marker = document.createElementNS(SVG_NS, "marker");
		marker.setAttribute("id", markerId);
		marker.setAttribute("markerUnits", "userSpaceOnUse");
		marker.setAttribute("orient", "auto");

		if (kind === "disc") {
			marker.setAttribute("viewBox", "0 0 8 8");
			marker.setAttribute("markerWidth", "6");
			marker.setAttribute("markerHeight", "6");
			marker.setAttribute("refX", "4");
			marker.setAttribute("refY", "4");

			const circle = document.createElementNS(SVG_NS, "circle");
			circle.setAttribute("cx", "4");
			circle.setAttribute("cy", "4");
			circle.setAttribute("r", "2.2");
			circle.style.fill = color;
			marker.appendChild(circle);
		} else {
			marker.setAttribute("viewBox", "0 0 12 12");
			marker.setAttribute("markerWidth", "9");
			marker.setAttribute("markerHeight", "9");
			marker.setAttribute("refY", "6");

			const head = document.createElementNS(SVG_NS, "path");
			if (kind === "arrow-end") {
				marker.setAttribute("refX", "8.2");
				head.setAttribute(
					"d",
					"M 2 2.2 Q 2 1.4 2.8 1.8 L 10.2 5.3 Q 11.1 6 10.2 6.7 L 2.8 10.2 Q 2 10.6 2 9.8 L 3.4 6 Z"
				);
			} else {
				marker.setAttribute("refX", "3.8");
				head.setAttribute(
					"d",
					"M 10 2.2 Q 10 1.4 9.2 1.8 L 1.8 5.3 Q 0.9 6 1.8 6.7 L 9.2 10.2 Q 10 10.6 10 9.8 L 8.6 6 Z"
				);
			}
			head.style.fill = color;
			marker.appendChild(head);
		}

		this.defs.appendChild(marker);
		this.markerCache.set(cacheKey, markerId);
		return markerId;
	}
}

import * as constants from "./consts";
import { LabelOrientation } from "./settings";
import { Point, Rect } from "./svgPathGenerator";
import { ArrowLineStyle, MarkerKind } from "./utils";

const SVG_NS = "http://www.w3.org/2000/svg";
let nextSvgInstanceId = 1;

export interface SvgArrowEntry {
	arrowId: string;
	pathEl: SVGPathElement;
	hitboxEl: SVGPathElement;
	labelEl?: SVGGElement;
	signature: string;
}

export interface BoxRenderSpec {
	key: string;
	arrowId: string;
	rect: Rect;
	color: string;
	opacity: string;
}

interface SvgBoxEntry {
	arrowId: string;
	rectEl: SVGRectElement;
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
	arrowId: string;
	pathD: string;
	color: string;
	opacity: string;
	lineStyle?: ArrowLineStyle;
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
 * Manages per-instance SVG <marker> definitions, arrow <path> elements, hitboxes, pill labels,
 * and Hover/Tap-to-Focus interaction state.
 */
export class SvgOverlayRenderer {
	private svg: SVGSVGElement;
	private defs: SVGDefsElement;
	private boxesLayer: SVGGElement;
	private pathsLayer: SVGGElement;
	private hitboxesLayer: SVGGElement;
	private labelsLayer: SVGGElement;
	private arrows: Map<string, SvgArrowEntry>;
	private boxes: Map<string, SvgBoxEntry>;
	private markerCache: Map<string, string>;
	private instanceId: number;
	private markerCounter: number;

	private interactionRoot: HTMLElement | null = null;
	private svgHasSeparateListeners = false;
	private focusedArrowId: string | null = null;
	private pinnedArrowId: string | null = null;

	private readonly handlePointerOver = (event: PointerEvent) => {
		if (event.pointerType === "touch") return;
		const target = event.target instanceof Element ? event.target.closest("[data-arrow-id]") : null;
		const arrowId = target?.getAttribute("data-arrow-id");
		if (!arrowId || !this.hasRenderedArrow(arrowId)) return;
		this.setFocusedArrow(arrowId);
	};

	private readonly handlePointerOut = (event: PointerEvent) => {
		if (event.pointerType === "touch") return;
		const fromEl = event.target instanceof Element ? event.target.closest("[data-arrow-id]") : null;
		if (!fromEl) return;

		const fromId = fromEl.getAttribute("data-arrow-id");
		const toEl = event.relatedTarget instanceof Element ? event.relatedTarget.closest("[data-arrow-id]") : null;
		const toId = toEl?.getAttribute("data-arrow-id") ?? null;

		if (toId && toId === fromId) {
			return;
		}
		if (toId && this.hasRenderedArrow(toId)) {
			this.setFocusedArrow(toId);
			return;
		}
		if (this.pinnedArrowId && this.hasRenderedArrow(this.pinnedArrowId)) {
			this.setFocusedArrow(this.pinnedArrowId);
		} else {
			this.setFocusedArrow(null);
		}
	};

	private readonly handlePointerLeaveRoot = (event: PointerEvent) => {
		if (event.pointerType === "touch") return;
		if (this.pinnedArrowId && this.hasRenderedArrow(this.pinnedArrowId)) {
			this.setFocusedArrow(this.pinnedArrowId);
		} else {
			this.setFocusedArrow(null);
		}
	};

	private readonly handleClick = (event: MouseEvent) => {
		const target = event.target instanceof Element ? event.target : null;
		const svgInteractive = target?.closest(".more-arrows-hitbox, .more-arrows-label");
		if (svgInteractive) {
			const arrowId = svgInteractive.getAttribute("data-arrow-id");
			if (arrowId && this.hasRenderedArrow(arrowId)) {
				// On desktop, pointerover may already have focused arrowId without pinning it:
				// first click pins it; clicking again toggles focus off.
				if (this.focusedArrowId === arrowId && this.pinnedArrowId !== arrowId) {
					this.pinnedArrowId = arrowId;
					this.applyFocusClasses();
				} else {
					this.toggleFocusedArrow(arrowId);
				}
			}
			return;
		}

		// Tapping/clicking empty space (not on any arrow element) clears active focus
		if (this.focusedArrowId !== null && !target?.closest("[data-arrow-id]")) {
			this.pinnedArrowId = null;
			this.setFocusedArrow(null);
		}
	};

	constructor(svg: SVGSVGElement) {
		this.svg = svg;
		this.arrows = new Map();
		this.boxes = new Map();
		this.markerCache = new Map();
		this.instanceId = nextSvgInstanceId++;
		this.markerCounter = 0;

		this.defs = document.createElementNS(SVG_NS, "defs");
		this.boxesLayer = document.createElementNS(SVG_NS, "g");
		this.boxesLayer.classList.add("more-arrows-boxes-layer");

		this.pathsLayer = document.createElementNS(SVG_NS, "g");
		this.pathsLayer.classList.add("more-arrows-layer");

		this.hitboxesLayer = document.createElementNS(SVG_NS, "g");
		this.hitboxesLayer.classList.add("more-arrows-hitboxes-layer");

		this.labelsLayer = document.createElementNS(SVG_NS, "g");
		this.labelsLayer.classList.add("more-arrows-labels-layer");

		svg.appendChild(this.defs);
		svg.appendChild(this.boxesLayer);
		svg.appendChild(this.pathsLayer);
		svg.appendChild(this.hitboxesLayer);
		svg.appendChild(this.labelsLayer);
	}

	attachInteractionRoot(rootEl: HTMLElement) {
		if (this.interactionRoot === rootEl) return;
		this.detachInteractionRoot();

		this.interactionRoot = rootEl;
		rootEl.addEventListener("pointerover", this.handlePointerOver);
		rootEl.addEventListener("pointerout", this.handlePointerOut);
		rootEl.addEventListener("pointerleave", this.handlePointerLeaveRoot);
		rootEl.addEventListener("click", this.handleClick);

		if (!rootEl.contains(this.svg)) {
			this.svgHasSeparateListeners = true;
			this.svg.addEventListener("pointerover", this.handlePointerOver);
			this.svg.addEventListener("pointerout", this.handlePointerOut);
			this.svg.addEventListener("click", this.handleClick);
		}

		if (this.focusedArrowId !== null) {
			this.applyFocusClasses();
		}
	}

	private detachInteractionRoot() {
		if (this.interactionRoot) {
			this.interactionRoot.removeEventListener("pointerover", this.handlePointerOver);
			this.interactionRoot.removeEventListener("pointerout", this.handlePointerOut);
			this.interactionRoot.removeEventListener("pointerleave", this.handlePointerLeaveRoot);
			this.interactionRoot.removeEventListener("click", this.handleClick);
			this.clearFocusClassesIn(this.interactionRoot);
			this.interactionRoot = null;
		}
		if (this.svgHasSeparateListeners) {
			this.svg.removeEventListener("pointerover", this.handlePointerOver);
			this.svg.removeEventListener("pointerout", this.handlePointerOut);
			this.svg.removeEventListener("click", this.handleClick);
			this.svgHasSeparateListeners = false;
		}
	}

	setFocusedArrow(arrowId: string | null) {
		if (arrowId === null) {
			this.pinnedArrowId = null;
		}
		if (this.focusedArrowId === arrowId) {
			if (arrowId !== null) {
				this.applyFocusClasses();
			}
			return;
		}
		this.focusedArrowId = arrowId;
		this.applyFocusClasses();
	}

	toggleFocusedArrow(arrowId: string) {
		if (this.focusedArrowId === arrowId) {
			this.pinnedArrowId = null;
			this.setFocusedArrow(null);
		} else {
			this.pinnedArrowId = arrowId;
			this.setFocusedArrow(arrowId);
		}
	}

	getFocusedArrow(): string | null {
		return this.focusedArrowId;
	}

	destroy() {
		this.detachInteractionRoot();
		this.focusedArrowId = null;
		this.pinnedArrowId = null;
		this.clearFocusClassesIn(this.svg);
		this.removeAllArrows();
	}

	private hasRenderedArrow(arrowId: string): boolean {
		for (const entry of this.arrows.values()) {
			if (entry.arrowId === arrowId) {
				return true;
			}
		}
		return false;
	}

	private clearFocusClassesIn(container: Element) {
		container.classList.remove("has-active-focus");
		const focused = container.querySelectorAll(".is-focused");
		for (const el of Array.from(focused)) {
			el.classList.remove("is-focused");
		}
	}

	private applyFocusClassesIn(container: Element, arrowId: string) {
		container.classList.add("has-active-focus");
		const candidates = container.querySelectorAll("[data-arrow-id]");
		for (const el of Array.from(candidates)) {
			if (el.getAttribute("data-arrow-id") === arrowId) {
				el.classList.add("is-focused");
			} else {
				el.classList.remove("is-focused");
			}
		}
	}

	private applyFocusClasses() {
		if (this.focusedArrowId === null) {
			this.clearFocusClassesIn(this.svg);
			if (this.interactionRoot) {
				this.clearFocusClassesIn(this.interactionRoot);
			}
			return;
		}

		const arrowId = this.focusedArrowId;
		if (this.interactionRoot) {
			this.applyFocusClassesIn(this.interactionRoot, arrowId);
			this.svg.classList.add("has-active-focus");
			if (!this.interactionRoot.contains(this.svg)) {
				this.applyFocusClassesIn(this.svg, arrowId);
			}
		} else {
			this.applyFocusClassesIn(this.svg, arrowId);
		}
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
				spec.arrowId,
				spec.pathD,
				spec.color,
				spec.opacity,
				spec.lineStyle ?? "solid",
				startMarkerId,
				endMarkerId,
				labelKey
			].join("|");

			const existing = oldArrows.get(spec.key);
			if (existing) {
				oldArrows.delete(spec.key);
				if (existing.signature !== signature) {
					existing.arrowId = spec.arrowId;
					this.applyPathAttributes(
						existing.pathEl,
						spec.arrowId,
						spec.pathD,
						spec.color,
						spec.opacity,
						spec.lineStyle,
						startMarkerId,
						endMarkerId
					);
					this.applyHitboxAttributes(existing.hitboxEl, spec.arrowId, spec.pathD);
					if (existing.labelEl) {
						existing.labelEl.remove();
						existing.labelEl = undefined;
					}
					if (spec.label && spec.labelPoint) {
						existing.labelEl = this.createLabelGroup(
							spec.arrowId,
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
					spec.arrowId,
					spec.pathD,
					spec.color,
					spec.opacity,
					spec.lineStyle,
					startMarkerId,
					endMarkerId
				);
				this.pathsLayer.appendChild(pathEl);

				const hitboxEl = document.createElementNS(SVG_NS, "path");
				hitboxEl.classList.add("more-arrows-hitbox");
				this.applyHitboxAttributes(hitboxEl, spec.arrowId, spec.pathD);
				this.hitboxesLayer.appendChild(hitboxEl);

				const entry: SvgArrowEntry = {
					arrowId: spec.arrowId,
					pathEl,
					hitboxEl,
					signature
				};
				if (spec.label && spec.labelPoint) {
					entry.labelEl = this.createLabelGroup(
						spec.arrowId,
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

		if (this.focusedArrowId !== null) {
			if (this.hasRenderedArrow(this.focusedArrowId)) {
				this.applyFocusClasses();
			} else {
				this.setFocusedArrow(null);
			}
		}
	}

	syncBoxes(specs: BoxRenderSpec[]) {
		const oldBoxes = this.boxes;
		const newBoxes = new Map<string, SvgBoxEntry>();

		for (const spec of specs) {
			const x = spec.rect.left.toFixed(2);
			const y = spec.rect.top.toFixed(2);
			const width = Math.max(0, spec.rect.width).toFixed(2);
			const height = Math.max(0, spec.rect.height).toFixed(2);
			const signature = [spec.arrowId, x, y, width, height, spec.color, spec.opacity].join("|");

			const existing = oldBoxes.get(spec.key);
			if (existing) {
				oldBoxes.delete(spec.key);
				if (existing.signature !== signature) {
					existing.arrowId = spec.arrowId;
					this.applyBoxAttributes(existing.rectEl, spec.arrowId, x, y, width, height, spec.color, spec.opacity);
					existing.signature = signature;
				}
				newBoxes.set(spec.key, existing);
			} else {
				const rectEl = document.createElementNS(SVG_NS, "rect");
				rectEl.classList.add("more-arrows-box");
				this.applyBoxAttributes(rectEl, spec.arrowId, x, y, width, height, spec.color, spec.opacity);
				this.boxesLayer.appendChild(rectEl);
				newBoxes.set(spec.key, {
					arrowId: spec.arrowId,
					rectEl,
					signature
				});
			}
		}

		for (const leftover of oldBoxes.values()) {
			leftover.rectEl.remove();
		}
		this.boxes = newBoxes;

		if (this.focusedArrowId !== null && this.hasRenderedArrow(this.focusedArrowId)) {
			this.applyFocusClasses();
		}
	}

	removeAllArrows(arrows?: Map<string, SvgArrowEntry>) {
		const target = arrows ?? this.arrows;
		target.forEach((entry, key) => {
			entry.pathEl.remove();
			entry.hitboxEl.remove();
			if (entry.labelEl) {
				entry.labelEl.remove();
			}
			target.delete(key);
		});

		if (!arrows) {
			this.removeAllBoxes();
			this.defs.replaceChildren();
			this.markerCache.clear();
			if (this.focusedArrowId !== null) {
				this.setFocusedArrow(null);
			}
		}
	}

	removeAllBoxes() {
		this.boxes.forEach((entry) => {
			entry.rectEl.remove();
		});
		this.boxes.clear();
	}

	private applyBoxAttributes(
		rectEl: SVGRectElement,
		arrowId: string,
		x: string,
		y: string,
		width: string,
		height: string,
		color: string,
		opacity: string
	) {
		rectEl.setAttribute("data-arrow-id", arrowId);
		rectEl.setAttribute("x", x);
		rectEl.setAttribute("y", y);
		rectEl.setAttribute("width", width);
		rectEl.setAttribute("height", height);
		rectEl.setAttribute("rx", "4");
		rectEl.setAttribute("ry", "4");
		rectEl.setAttribute("fill", "none");
		rectEl.setAttribute("stroke", color);
		rectEl.style.opacity = opacity;
	}

	private applyPathAttributes(
		pathEl: SVGPathElement,
		arrowId: string,
		pathD: string,
		color: string,
		opacity: string,
		lineStyle: ArrowLineStyle | undefined,
		startMarkerId: string,
		endMarkerId: string
	) {
		pathEl.setAttribute("data-arrow-id", arrowId);
		pathEl.setAttribute("d", pathD);
		pathEl.setAttribute("fill", "none");
		pathEl.setAttribute("stroke", color);
		pathEl.setAttribute("stroke-width", constants.ARROW_STROKE_WIDTH.toString());
		pathEl.setAttribute("stroke-linecap", "round");
		pathEl.setAttribute("stroke-linejoin", "round");
		pathEl.style.opacity = opacity;

		if (lineStyle === "dashed") {
			pathEl.setAttribute("stroke-dasharray", "7 5");
		} else if (lineStyle === "dotted") {
			pathEl.setAttribute("stroke-dasharray", "2 5");
		} else {
			pathEl.removeAttribute("stroke-dasharray");
		}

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

	private applyHitboxAttributes(hitboxEl: SVGPathElement, arrowId: string, pathD: string) {
		hitboxEl.setAttribute("data-arrow-id", arrowId);
		hitboxEl.setAttribute("d", pathD);
		hitboxEl.setAttribute("fill", "none");
		hitboxEl.setAttribute("stroke", "transparent");
		hitboxEl.setAttribute("stroke-width", "14");
		hitboxEl.setAttribute("stroke-linecap", "round");
		hitboxEl.setAttribute("stroke-linejoin", "round");
		hitboxEl.setAttribute("pointer-events", "stroke");
	}

	private createLabelGroup(
		arrowId: string,
		label: string,
		point: Point,
		color: string,
		opacity: string,
		bounds: OverlayHorizontalBounds,
		hint?: LabelLayoutHint
	): SVGGElement {
		const group = document.createElementNS(SVG_NS, "g");
		group.classList.add(constants.ARROW_LABEL_CLASS);
		group.setAttribute("data-arrow-id", arrowId);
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

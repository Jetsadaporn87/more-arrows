import * as constants from "./consts";
import { LabelOrientation } from "./settings";
import { Point, Rect, buildNoteBrace } from "./svgPathGenerator";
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

export interface OverlayHitCandidate {
	arrowId: string;
	branchIndex: number | null;
}

export interface OverlaySelectionHandlers {
	onSelectionMatches?: (
		matches: OverlayHitCandidate[],
		clientX: number,
		clientY: number
	) => void;
	onClearSelection?: () => void;
}

export interface ArrowRenderSpec {
	key: string;
	arrowId: string;
	branchIndex?: number;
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
	private selectionHandlers: OverlaySelectionHandlers | null = null;
	private interactiveGate: (() => boolean) | null = null;
	private reconnectOrigin: { arrowId: string; branchIndex: number | null } | null = null;
	private touchGesture: {
		identifier: number;
		startX: number;
		startY: number;
		startedAt: number;
		moved: boolean;
	} | null = null;
	private lastTouchHandledAt = 0;

	private isInteractionAllowed(): boolean {
		if (this.interactiveGate) {
			return Boolean(this.interactiveGate());
		}
		const rootContainer =
			typeof this.interactionRoot?.closest === "function"
				? this.interactionRoot.closest(".markdown-source-view, .markdown-reading-view")
				: null;
		if (rootContainer) {
			return Boolean(rootContainer.classList?.contains("more-arrows-connection-mode"));
		}
		return true;
	}

	private readonly handlePointerOver = (event: PointerEvent) => {
		if (event.pointerType === "touch" || !this.isInteractionAllowed()) return;
		const target = event.target instanceof Element ? event.target.closest("[data-arrow-id]") : null;
		const arrowId = target?.getAttribute("data-arrow-id");
		if (!arrowId || !this.hasRenderedArrow(arrowId)) return;
		this.setFocusedArrow(arrowId);
	};

	private readonly handlePointerOut = (event: PointerEvent) => {
		if (event.pointerType === "touch" || !this.isInteractionAllowed()) return;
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

	private collectHitCandidatesAtPoint(event: MouseEvent): OverlayHitCandidate[] {
		const rawElements: Element[] = [];
		const hasElementCtor = typeof Element !== "undefined";
		if (
			typeof document !== "undefined" &&
			typeof document.elementsFromPoint === "function" &&
			Number.isFinite(event.clientX) &&
			Number.isFinite(event.clientY)
		) {
			try {
				rawElements.push(...document.elementsFromPoint(event.clientX, event.clientY));
			} catch {
				// Ignore synthetic environment failures
			}
		}
		if (
			event.target &&
			(hasElementCtor ? event.target instanceof Element : typeof (event.target as Element).closest === "function") &&
			!rawElements.includes(event.target as Element)
		) {
			rawElements.unshift(event.target as Element);
		}

		const matches: OverlayHitCandidate[] = [];
		const seen = new Set<string>();
		for (const raw of rawElements) {
			const interactive = raw.closest(".more-arrows-hitbox, .more-arrows-label, .more-arrows-path");
			if (!interactive || !this.svg.contains(interactive)) continue;
			const arrowId = interactive.getAttribute("data-arrow-id");
			if (!arrowId || !this.hasRenderedArrow(arrowId)) continue;
			const branchAttr = interactive.getAttribute("data-arrow-branch");
			const parsedBranch =
				branchAttr !== null && branchAttr !== "" ? Number(branchAttr) : null;
			const branchIndex =
				parsedBranch !== null && Number.isInteger(parsedBranch) && parsedBranch >= 0
					? parsedBranch
					: null;
			const dedupeKey = `${arrowId}::${branchIndex ?? "all"}`;
			if (seen.has(dedupeKey)) continue;
			seen.add(dedupeKey);
			matches.push({ arrowId, branchIndex });
		}

		return matches;
	}

	private dispatchSelectionMatches(
		matches: OverlayHitCandidate[],
		clientX: number,
		clientY: number
	) {
		if (this.selectionHandlers?.onSelectionMatches) {
			this.selectionHandlers.onSelectionMatches(matches, clientX, clientY);
			return;
		}
		const custom = new CustomEvent("more-arrows-overlay-select", {
			bubbles: true,
			cancelable: true,
			detail: {
				matches,
				clientX,
				clientY
			}
		});
		this.svg.dispatchEvent(custom);
		if (custom.defaultPrevented) {
			return;
		}

		const primaryId = matches[0].arrowId;
		if (this.focusedArrowId === primaryId && this.pinnedArrowId !== primaryId) {
			this.pinnedArrowId = primaryId;
			this.applyFocusClasses();
		} else {
			this.toggleFocusedArrow(primaryId);
		}
	}

	private readonly handleTouchStart = (event: TouchEvent) => {
		// NEVER preventDefault on touchstart so native scrolling & gestures remain untouched.
		if (!this.isInteractionAllowed() || !event.touches || event.touches.length !== 1) {
			this.touchGesture = null;
			return;
		}
		const t = event.touches[0];
		this.touchGesture = {
			identifier: t.identifier,
			startX: t.clientX,
			startY: t.clientY,
			startedAt: Date.now(),
			moved: false
		};
	};

	private readonly handleTouchMove = (event: TouchEvent) => {
		if (!this.touchGesture) return;
		if (!event.touches || event.touches.length !== 1) {
			this.touchGesture = null;
			return;
		}
		const t = Array.from(event.touches).find((item) => item.identifier === this.touchGesture?.identifier) ?? event.touches[0];
		if (Math.hypot(t.clientX - this.touchGesture.startX, t.clientY - this.touchGesture.startY) > 10) {
			this.touchGesture.moved = true;
		}
	};

	private readonly handleTouchCancel = () => {
		this.touchGesture = null;
	};

	private readonly handleTouchEnd = (event: TouchEvent) => {
		const gesture = this.touchGesture;
		this.touchGesture = null;
		if (!gesture || gesture.moved || Date.now() - gesture.startedAt >= 350 || !this.isInteractionAllowed()) {
			return;
		}
		const changed = event.changedTouches;
		if (!changed || changed.length === 0) return;
		const touch =
			Array.from(changed).find((item) => item.identifier === gesture.identifier) ?? changed[0];
		const matches = this.collectHitCandidatesAtPoint({
			target: event.target,
			clientX: touch.clientX,
			clientY: touch.clientY
		} as unknown as MouseEvent);
		if (matches.length === 0) {
			return;
		}
		event.preventDefault?.();
		event.stopPropagation?.();
		this.lastTouchHandledAt = Date.now();
		this.dispatchSelectionMatches(matches, touch.clientX, touch.clientY);
	};

	private readonly handleMouseDown = (event: MouseEvent) => {
		if (!this.isInteractionAllowed() || event.button !== 0) return;
		if (this.lastTouchHandledAt > 0 && Date.now() - this.lastTouchHandledAt < 450) return;
		const matches = this.collectHitCandidatesAtPoint(event);
		if (matches.length > 0) {
			event.preventDefault?.();
			event.stopPropagation?.();
		}
	};

	private readonly handleClick = (event: MouseEvent) => {
		if (!this.isInteractionAllowed()) {
			return;
		}
		const hasElementCtor = typeof Element !== "undefined";
		const target =
			event.target &&
			(hasElementCtor ? event.target instanceof Element : typeof (event.target as Element).closest === "function")
				? (event.target as Element)
				: null;
		const matches = this.collectHitCandidatesAtPoint(event);
		if (this.lastTouchHandledAt > 0 && Date.now() - this.lastTouchHandledAt < 450 && matches.length > 0) {
			event.preventDefault?.();
			event.stopPropagation?.();
			return;
		}
		if (matches.length > 0) {
			event.preventDefault?.();
			event.stopPropagation?.();
			this.dispatchSelectionMatches(matches, event.clientX, event.clientY);
			return;
		}

		// Tapping/clicking empty space (not on any arrow element) clears active focus
		if (!target?.closest("[data-arrow-id]")) {
			if (this.selectionHandlers?.onClearSelection) {
				this.selectionHandlers.onClearSelection();
				return;
			}
			const clearEv = new CustomEvent("more-arrows-overlay-clear", {
				bubbles: true,
				cancelable: true
			});
			this.svg.dispatchEvent(clearEv);
			if (this.focusedArrowId !== null) {
				this.pinnedArrowId = null;
				this.setFocusedArrow(null);
			}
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
		rootEl.addEventListener("touchstart", this.handleTouchStart, { passive: true });
		rootEl.addEventListener("touchmove", this.handleTouchMove, { passive: true });
		rootEl.addEventListener("touchend", this.handleTouchEnd);
		rootEl.addEventListener("touchcancel", this.handleTouchCancel);
		rootEl.addEventListener("mousedown", this.handleMouseDown);
		rootEl.addEventListener("click", this.handleClick);

		if (!rootEl.contains(this.svg)) {
			this.svgHasSeparateListeners = true;
			this.svg.addEventListener("pointerover", this.handlePointerOver);
			this.svg.addEventListener("pointerout", this.handlePointerOut);
			this.svg.addEventListener("touchstart", this.handleTouchStart, { passive: true });
			this.svg.addEventListener("touchmove", this.handleTouchMove, { passive: true });
			this.svg.addEventListener("touchend", this.handleTouchEnd);
			this.svg.addEventListener("touchcancel", this.handleTouchCancel);
			this.svg.addEventListener("mousedown", this.handleMouseDown);
			this.svg.addEventListener("click", this.handleClick);
		}

		if (this.focusedArrowId !== null) {
			this.applyFocusClasses();
		}
	}

	private detachInteractionRoot() {
		this.touchGesture = null;
		if (this.interactionRoot) {
			this.interactionRoot.removeEventListener("pointerover", this.handlePointerOver);
			this.interactionRoot.removeEventListener("pointerout", this.handlePointerOut);
			this.interactionRoot.removeEventListener("pointerleave", this.handlePointerLeaveRoot);
			this.interactionRoot.removeEventListener("touchstart", this.handleTouchStart);
			this.interactionRoot.removeEventListener("touchmove", this.handleTouchMove);
			this.interactionRoot.removeEventListener("touchend", this.handleTouchEnd);
			this.interactionRoot.removeEventListener("touchcancel", this.handleTouchCancel);
			this.interactionRoot.removeEventListener("mousedown", this.handleMouseDown);
			this.interactionRoot.removeEventListener("click", this.handleClick);
			this.clearFocusClassesIn(this.interactionRoot);
			this.interactionRoot = null;
		}
		if (this.svgHasSeparateListeners) {
			this.svg.removeEventListener("pointerover", this.handlePointerOver);
			this.svg.removeEventListener("pointerout", this.handlePointerOut);
			this.svg.removeEventListener("touchstart", this.handleTouchStart);
			this.svg.removeEventListener("touchmove", this.handleTouchMove);
			this.svg.removeEventListener("touchend", this.handleTouchEnd);
			this.svg.removeEventListener("touchcancel", this.handleTouchCancel);
			this.svg.removeEventListener("mousedown", this.handleMouseDown);
			this.svg.removeEventListener("click", this.handleClick);
			this.svgHasSeparateListeners = false;
		}
	}

	setInteractiveGate(gate: (() => boolean) | null) {
		this.interactiveGate = gate;
	}

	setSelectionHandlers(handlers: OverlaySelectionHandlers | null) {
		this.selectionHandlers = handlers;
	}

	setExternalSelection(arrowId: string | null) {
		this.pinnedArrowId = arrowId;
		this.setFocusedArrow(arrowId);
	}

	setReconnectOrigin(arrowId: string | null, branchIndex: number | null = null) {
		this.reconnectOrigin = arrowId ? { arrowId, branchIndex } : null;
		this.applyReconnectOriginClasses();
	}

	private applyReconnectOriginClasses() {
		for (const entry of this.arrows.values()) {
			const match =
				this.reconnectOrigin !== null &&
				entry.arrowId === this.reconnectOrigin.arrowId &&
				(this.reconnectOrigin.branchIndex === null ||
					entry.pathEl.getAttribute("data-arrow-branch") ===
						String(this.reconnectOrigin.branchIndex));
			if (match) {
				entry.pathEl.classList.add("more-arrows-reconnect-origin");
			} else {
				entry.pathEl.classList.remove("more-arrows-reconnect-origin");
			}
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
				spec.branchIndex ?? "",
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
						endMarkerId,
						spec.branchIndex
					);
					this.applyHitboxAttributes(
						existing.hitboxEl,
						spec.arrowId,
						spec.pathD,
						spec.branchIndex
					);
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
							spec.labelHint,
							spec.branchIndex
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
					endMarkerId,
					spec.branchIndex
				);
				this.pathsLayer.appendChild(pathEl);

				const hitboxEl = document.createElementNS(SVG_NS, "path");
				hitboxEl.classList.add("more-arrows-hitbox");
				this.applyHitboxAttributes(hitboxEl, spec.arrowId, spec.pathD, spec.branchIndex);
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
						spec.labelHint,
						spec.branchIndex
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
		this.applyReconnectOriginClasses();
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
			this.lineObserver?.disconnect();
			this.observedLines.clear();
			this.realign = undefined;
			this.bracePath?.remove();
			this.bracePath = undefined;
			this.removeAllBoxes();
			this.defs.replaceChildren();
			this.markerCache.clear();
			if (this.focusedArrowId !== null) {
				this.setFocusedArrow(null);
			}
		}
	}

	private bracePath?: SVGPathElement;
	private lineObserver?: ResizeObserver;
	private observedLines = new Set<Element>();
	private realign?: () => void;

	syncNoteBraces(host: HTMLElement, origin: { left: number; top: number; maxSafeX: number }, view?: import('@codemirror/view').EditorView, realign?: () => void) {
		const lines = new Set<Element>();
		this.realign = realign;
		const bounds = new Map<string | Element, { left: number; right: number; top: number; bottom: number; parts: Set<HTMLElement> }>();
		for (const el of Array.from(host.querySelectorAll<HTMLElement>("span.ma-note-brace"))) {
			const embed = el.closest(".cm-html-embed");
			let key: string | Element = el.dataset.maNoteGroup || el;
			if (embed && view?.contentDOM?.contains(embed)) {
				try { key = String(view.posAtDOM(embed)); } catch { /* detached during layout */ }
			}
			for (const rect of Array.from(el.getClientRects())) {
				if (rect.width < 1 || rect.height < 1) continue;
				const prev = parseFloat(el.style.getPropertyValue("--ma-group-x")) || 0;
				const box = bounds.get(key) ?? {left:rect.left-prev, right:rect.right-prev,top:rect.top,bottom:rect.bottom,parts:new Set<HTMLElement>()};
				box.parts.add(el);
				box.left = Math.min(box.left, rect.left-prev);
				box.right = Math.max(box.right, rect.right-prev);
				box.top = Math.min(box.top, rect.top);
				box.bottom = Math.max(box.bottom, rect.bottom);
				bounds.set(key, box);
			}
		}
		const paths: string[] = [];
		const controls = new Map<string, HTMLElement>();
		for (const el of Array.from(host.querySelectorAll<HTMLElement>(".ma-brace-control"))) {
			controls.set(el.dataset.maFor!,el);
		}
		for (const [key,b] of bounds) {
			const label = typeof key === "string" ? controls.get(key) :
				key.nextElementSibling as HTMLElement | null;
			const first = Array.from(b.parts)[0];
			const line = first.closest(".cm-line, p");
			const factor = first.classList.contains("ma-align-center") ? .5 :
				first.classList.contains("ma-align-right") ? 1 : 0;
			const hasLabel = label?.matches(".ma-brace-label,.ma-brace-add");
			let offset = 0;
			if (factor && line) {
				lines.add(line);
				const style = line.ownerDocument.defaultView!.getComputedStyle(line);
				const edge = Math.min(origin.left + origin.maxSafeX,
					line.getBoundingClientRect().right - (parseFloat(style.paddingRight)||0));
				const space = hasLabel && label ? 20 + label.getBoundingClientRect().width : 12;
				offset = Math.floor(Math.max(0,edge - b.right - space) * factor);
			}
			for (const part of b.parts) {
				const prev = parseFloat(part.style.getPropertyValue("--ma-group-x")) || 0;
				if (prev !== offset) part.style.setProperty("--ma-group-x",offset+"px");
			}
			b.right += offset;
			if (label && hasLabel) {
				const rect = label.getBoundingClientRect();
				const left = rect.left - Number(label.dataset.maDx || 0);
				const top = rect.top - Number(label.dataset.maDy || 0);
				const dx = Math.round(b.right + 20 - left);
				const dy = Math.round((b.top + b.bottom - rect.height)/2 - top);
				const fits = b.right + 20 + rect.width <= origin.left + origin.maxSafeX &&
					rect.height <= b.bottom - b.top + 12 && top < b.bottom + 12 &&
					!label.nextSibling?.textContent?.trim();
				const tx = fits ? dx : 0, ty = fits ? dy : 0;
				if (label.dataset.maDx !== String(tx) || label.dataset.maDy !== String(ty)) {
					label.dataset.maDx = String(tx);
					label.dataset.maDy = String(ty);
					label.style.transform = "translate("+tx+"px,"+ty+"px)";
				}
			}
			const x = Math.min(b.right - origin.left + 2, origin.maxSafeX - 11);
			if (x < b.right - origin.left) continue;
			const path = buildNoteBrace(x, b.top - origin.top, b.bottom - origin.top);
			if (path) paths.push(path);
		}
		if (realign && lines.size && typeof ResizeObserver !== "undefined") {
			this.lineObserver ??= new ResizeObserver(()=>this.realign?.());
		}
		for (const el of this.observedLines) if (!lines.has(el)) this.lineObserver?.unobserve(el);
		for (const el of lines) if (!this.observedLines.has(el)) this.lineObserver?.observe(el);
		this.observedLines = lines;
		if (!paths.length) {
			this.bracePath?.remove();
			this.bracePath = undefined;
			return;
		}
		if (!this.bracePath) {
			const path = host.ownerDocument.createElementNS(SVG_NS, "path");
			path.setAttribute("class", "ma-brace-path");
			path.setAttribute("fill", "none");
			path.setAttribute("stroke", "var(--interactive-accent)");
			path.setAttribute("stroke-width", "1.8");
			path.setAttribute("stroke-linecap", "round");
			path.setAttribute("pointer-events", "none");
			this.svg.appendChild(path);
			this.bracePath = path;
		}
		this.bracePath.setAttribute("d", paths.join(" "));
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
		endMarkerId: string,
		branchIndex?: number
	) {
		pathEl.setAttribute("data-arrow-id", arrowId);
		if (branchIndex !== undefined) {
			pathEl.setAttribute("data-arrow-branch", String(branchIndex));
		} else {
			pathEl.removeAttribute("data-arrow-branch");
		}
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

	private applyHitboxAttributes(
		hitboxEl: SVGPathElement,
		arrowId: string,
		pathD: string,
		branchIndex?: number
	) {
		hitboxEl.setAttribute("data-arrow-id", arrowId);
		if (branchIndex !== undefined) {
			hitboxEl.setAttribute("data-arrow-branch", String(branchIndex));
		} else {
			hitboxEl.removeAttribute("data-arrow-branch");
		}
		hitboxEl.setAttribute("d", pathD);
		hitboxEl.setAttribute("fill", "none");
		hitboxEl.setAttribute("stroke", "#000");
		hitboxEl.setAttribute("stroke-opacity", "0");
		hitboxEl.setAttribute("stroke-width", "20");
		hitboxEl.setAttribute("stroke-linecap", "round");
		hitboxEl.setAttribute("stroke-linejoin", "round");
	}

	private createLabelGroup(
		arrowId: string,
		label: string,
		point: Point,
		color: string,
		opacity: string,
		bounds: OverlayHorizontalBounds,
		hint?: LabelLayoutHint,
		branchIndex?: number
	): SVGGElement {
		const group = document.createElementNS(SVG_NS, "g");
		group.classList.add(constants.ARROW_LABEL_CLASS);
		group.setAttribute("data-arrow-id", arrowId);
		if (branchIndex !== undefined) {
			group.setAttribute("data-arrow-branch", String(branchIndex));
		}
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
		// - Vertical: use free gutter left of the trunk before covering a short shaft.
		// - Horizontal: align left of trunkX (or at most textLeft - 8) so horizontal text doesn't overlap paragraph
		if (isVertical) {
			if (hint?.maxRight !== undefined) {
				const upperCx = hint.maxRight - visualW / 2;
				if (hint.preferRight !== undefined) cx = hint.preferRight - visualW / 2;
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
			marker.setAttribute("markerWidth", "10");
			marker.setAttribute("markerHeight", "9");
			marker.setAttribute("refY", "6");

			const head = document.createElementNS(SVG_NS, "path");
			if (kind === "arrow-end") {
				marker.setAttribute("refX", "8.2");
				head.setAttribute(
					"d",
					"M 0 5 H 3 L 1.4 2.6 Q 1 1.8 2 2.2 L 10.6 5.55 Q 11.4 6 10.6 6.45 L 2 9.8 Q 1 10.2 1.4 9.4 L 3 7 H 0 Z"
				);
			} else {
				marker.setAttribute("refX", "3.8");
				head.setAttribute(
					"d",
					"M 12 5 H 9 L 10.6 2.6 Q 11 1.8 10 2.2 L 1.4 5.55 Q 0.6 6 1.4 6.45 L 10 9.8 Q 11 10.2 10.6 9.4 L 9 7 H 12 Z"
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

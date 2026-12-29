import { inspectorDisplay } from "./branchDisplay";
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
	LogicalBoxGeometry,
	MarginTrackItem,
	Point,
	Rect,
	marginBranchTips,
	assignMarginTracks,
	buildDiagonalArrowPath,
	buildMarginArrowPath,
	buildStraightArrowPath,
	computeLogicalBoxGeometry,
	resolveBoxAnchorRect
} from "./svgPathGenerator";
import { measureListTarget, visibleBoxRouter } from "./visibleBoxRouting";
import { ArrowRenderSpec, BoxRenderSpec, LabelLayoutHint, SvgArrowEntry, SvgOverlayRenderer } from "./svgOverlayRenderer";

interface PendingMarginDraw {
	key: string;
	arrowId: string;
	branchIndex: number;
	groupKey: string;
	startPoint: Point;
	endPoint: Point;
	listTarget?: ReturnType<typeof measureListTarget>;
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
	onConfirm?: () => void;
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
		const display = inspectorDisplay(this.svgHost, getArrowConfigFromView(this.view));
		const config = display.config;
		const routeLiveBoxes = visibleBoxRouter(this.view.contentDOM, origin, config.incrementalRouting !== false, config.sharedBranchRouting !== false);
		const specs: ArrowRenderSpec[] = [];
		const boxSpecs: BoxRenderSpec[] = [];
		const seenBoxEndpoints = new Set<string>();
		const pendingMargins: PendingMarginDraw[] = [];
		const marginTrackGroups = new Map<string, MarginTrackItem>();
		let minAnchorX = Infinity;

		const emitEndpointBoxes = (
			keyPrefix: string,
			arrowId: string,
			geometry: LogicalBoxGeometry,
			boxColor: string,
			opacity: string
		) => {
			if (seenBoxEndpoints.has(keyPrefix)) return;
			seenBoxEndpoints.add(keyPrefix);
			geometry.lineRects.forEach((rect, lineIdx) => {
				boxSpecs.push({
					key: `${keyPrefix}::${lineIdx}`,
					arrowId,
					rect,
					color: boxColor,
					opacity
				});
			});
		};

		for (const collection of arrowIdentifierCollections) {
			const start = collection.start;
			if (!start) continue;
			if (this.isPosFolded(start.from)) continue;

			const startOffscreen = posToOffscreenPosition(this.view, start.from);
			const startEl = startOffscreen === 0 ? this.resolveOnscreenElement(start) : null;
			if (startOffscreen === 0 && !startEl) continue;

			const color = colorToEffectiveColor(start.arrowData.color, config);
			const startBoxColor = start.arrowData.boxColor
				? colorToEffectiveColor(start.arrowData.boxColor, config)
				: color;
			const startBox =
				startOffscreen === 0 && startEl && start.arrowData.isBox
					? this.measureBoxEndpoint(startEl, start, origin)
					: null;

			const multiCount = collection.ends.length;
			let startBoxEmitted = false;
			const emitStartBox = () => {
				if (!startBoxEmitted && startBox) {
					startBoxEmitted = true;
					emitEndpointBoxes(
						`lp::${collection.identifier}::${start.from}`,
						collection.identifier,
						startBox.geometry,
						startBoxColor,
						start.arrowData.opacity.toString()
					);
				}
			};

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

				const endBox =
					endOffscreen === 0 && endEl && end.arrowData.isBox
						? this.measureBoxEndpoint(endEl, end, origin)
						: null;
				const emitEndBox = () => {
					if (endBox) {
						const effectiveEndBoxColor = end.arrowData.boxColor
							? colorToEffectiveColor(end.arrowData.boxColor, config)
							: startBoxColor;
						emitEndpointBoxes(
							`lp::${collection.identifier}::${end.from}`,
							collection.identifier,
							endBox.geometry,
							effectiveEndBoxColor,
							start.arrowData.opacity.toString()
						);
					}
				};

				const { startMarker, endMarker } = getStartEndMarkers(
					start.arrowData.arrowArrowhead,
					end.arrowData.arrowArrowhead
				);

				const arrowType = display.type(start.arrowData.type || constants.MARGIN, multiCount > 1, Boolean(start.arrowData.isBox || end.arrowData.isBox));
				const labelOrientation = getEffectiveLabelOrientation(start.arrowData, config);
				let generated: GeneratedArrowPath | null = null;
				let labelHint: LabelLayoutHint | undefined;
				const showStartMarker = startOffscreen === 0;
				const showEndMarker = endOffscreen === 0;

				const startRefY = this.getEndpointMidY(start, startEl, startOffscreen, startBox?.geometry ?? null, false, origin);
				const endRefY = this.getEndpointMidY(end, endEl, endOffscreen, endBox?.geometry ?? null, true, origin);

				const routed = startBox && endBox &&
					(arrowType === constants.MARGIN || arrowType === constants.STRAIGHT)
					? routeLiveBoxes(startBox.geometry, endBox.geometry, arrowType === constants.MARGIN, endIndex, `${collection.identifier}::${endIndex}`, multiCount > 1)
					: null;
				if (routed) {
					generated = routed;
				} else if (arrowType === constants.DIAGONAL || arrowType === constants.STRAIGHT) {
					const startRect = this.getElementOrOffscreenRect(
						start,
						startEl,
						startOffscreen,
						false,
						origin,
						startBox?.geometry ?? null,
						endRefY
					);
					const endRect = this.getElementOrOffscreenRect(
						end,
						endEl,
						endOffscreen,
						true,
						origin,
						endBox?.geometry ?? null,
						startRefY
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
						const startTargetEl =
							startBox && startBox.fragments.length > 0
								? this.pickFragmentForAnchorRect(startBox.fragments, startRect, origin) ?? startEl
								: startEl;
						const endTargetEl =
							endBox && endBox.fragments.length > 0
								? this.pickFragmentForAnchorRect(endBox.fragments, endRect, origin) ?? endEl
								: endEl;
						const startLineRect = startTargetEl ? this.getLineRect(startTargetEl, origin) : null;
						const endLineRect = endTargetEl ? this.getLineRect(endTargetEl, origin) : null;
						const hasInterveningLine =
							startOffscreen === 0 && endOffscreen === 0
								? this.hasInterveningContentLine(startTargetEl, endTargetEl)
								: undefined;
						const startHasTextToRight = startTargetEl
							? this.hasTextToRightOnSameVisualLine(
									startTargetEl,
									startBox ? startRect : undefined,
									startBox ? origin : undefined
								)
							: undefined;
						const endHasTextToRight = endTargetEl
							? this.hasTextToRightOnSameVisualLine(
									endTargetEl,
									endBox ? endRect : undefined,
									endBox ? origin : undefined
								)
							: undefined;
						if (showStartMarker && showEndMarker && !start.arrowData.isBox && !end.arrowData.isBox && config.diagonalArrowStyle === "fluid") {
							routeLiveBoxes.queue(`${collection.identifier}::${endIndex}`, startRect, endRect, multiCount > 1);
						}
						generated = routeLiveBoxes.diagonal(`${collection.identifier}::${endIndex}`, () => buildDiagonalArrowPath({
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
						}));
					}
				} else {
					const anchors = this.resolveMarginAnchors(
						start,
						end,
						startEl,
						endEl,
						startOffscreen,
						endOffscreen,
						origin,
						startBox?.geometry ?? null,
						endBox?.geometry ?? null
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
						listTarget: multiCount > 1 && config.sharedBranchRouting !== false && !end.arrowData.isBox
							? measureListTarget(endEl, origin) : undefined,
						key: `${collection.identifier}::${endIndex}`,
						arrowId: collection.identifier,
						branchIndex: endIndex,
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
						labelOrientation,
						onConfirm: () => {
							emitStartBox();
							emitEndBox();
						}
					});
					continue;
				}

				if (!generated) continue;
				emitStartBox();
				emitEndBox();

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
					branchIndex: endIndex,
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

			const branchTips = marginBranchTips(pendingMargins);
			for (const item of pendingMargins) {
				const resolvedTrack = trackMap.get(item.groupKey) ?? item.explicitTrack ?? 0;
				const generated = buildMarginArrowPath(item.startPoint, branchTips.get(item) ?? item.endPoint, {
					minSafeX: origin.minSafeX,
					track: resolvedTrack,
					startOffscreen: item.startOffscreen,
					endOffscreen: item.endOffscreen
				});
				if (!generated) continue;
				if (!item.startOffscreen && !item.endOffscreen) {
					routeLiveBoxes.share(item.key, {
						kind: "margin", start: item.startPoint, listTarget: item.listTarget,
						end: branchTips.get(item) ?? item.endPoint, lane: generated.labelPoint.x
					});
				}
				item.onConfirm?.();

				specs.push({
					key: item.key,
					arrowId: item.arrowId,
					branchIndex: item.branchIndex,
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

		const syncBraces = (): void => this.renderer.syncNoteBraces?.(this.svgHost, this.getHostOrigin(), this.view, syncBraces);
		this.renderer.syncNoteBraces?.(this.svgHost, origin, this.view, syncBraces);
		routeLiveBoxes.finish(specs, boxSpecs);
		this.renderer.syncBoxes(boxSpecs);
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

	setExternalSelection(arrowId: string | null) {
		this.renderer.setExternalSelection(arrowId);
	}

	setReconnectOrigin(arrowId: string | null, branchIndex: number | null = null) {
		this.renderer.setReconnectOrigin(arrowId, branchIndex);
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

	private pickFragmentForAnchorRect(
		fragments: HTMLElement[],
		anchorRect: Rect,
		origin: HostOrigin
	): HTMLElement | null {
		if (fragments.length === 0) return null;
		const bandTop = origin.top + anchorRect.top;
		const bandBottom = origin.top + anchorRect.bottom;
		let best: HTMLElement | null = null;
		let bestRight = -Infinity;

		for (const frag of fragments) {
			const rects = Array.from(frag.getClientRects());
			const candidates = rects.length > 0 ? rects : [frag.getBoundingClientRect()];
			for (const r of candidates) {
				if (r.bottom >= bandTop - 1 && r.top <= bandBottom + 1) {
					if (r.right >= bestRight) {
						bestRight = r.right;
						best = frag;
					}
				}
			}
		}

		return best ?? fragments[fragments.length - 1];
	}

	private hasTextToRightOnSameVisualLine(
		targetEl: HTMLElement,
		anchorRect?: Rect,
		origin?: HostOrigin
	): boolean | undefined {
		const lineEl = targetEl.closest(".cm-line");
		if (!(lineEl instanceof HTMLElement)) return undefined;

		let targetMidY: number;
		let targetRight: number;
		if (anchorRect && origin) {
			targetMidY = origin.top + anchorRect.top + anchorRect.height / 2;
			targetRight = origin.left + anchorRect.right;
		} else {
			const targetRect = targetEl.getBoundingClientRect();
			if (targetRect.width === 0 && targetRect.height === 0) return undefined;
			targetMidY = targetRect.top + targetRect.height / 2;
			targetRight = targetRect.right;
		}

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
					if (r.top <= targetMidY + 2 && r.bottom >= targetMidY - 2 && r.left >= targetRight - 5) {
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

	private getCheckboxAvoidRects(fragments: HTMLElement[], origin: HostOrigin): Rect[] {
		const seenLines = new Set<HTMLElement>();
		const avoidRects: Rect[] = [];

		for (const frag of fragments) {
			const lineEl = frag.closest(".cm-line");
			if (!(lineEl instanceof HTMLElement) || seenLines.has(lineEl)) continue;
			seenLines.add(lineEl);

			const checkbox = lineEl.querySelector(".task-list-item-checkbox, input[type='checkbox']");
			if (!(checkbox instanceof HTMLElement)) continue;
			const rect = checkbox.getBoundingClientRect();
			if (rect.width > 0 && rect.height > 0) {
				avoidRects.push(this.domRectToSvgRect(rect, origin));
			}
		}

		return avoidRects;
	}

	private measureBoxEndpoint(
		el: HTMLElement,
		arrow: ArrowIdentifierPosData,
		origin: HostOrigin
	): { geometry: LogicalBoxGeometry; fragments: HTMLElement[] } | null {
		const fragments = this.findBoxElements(el, arrow.from);
		if (fragments.length === 0) return null;

		const svgRects: Rect[] = [];
		for (const frag of fragments) {
			const clientRects = Array.from(frag.getClientRects());
			if (clientRects.length > 0) {
				for (const r of clientRects) {
					svgRects.push(this.domRectToSvgRect(r, origin));
				}
			} else {
				svgRects.push(this.domRectToSvgRect(frag.getBoundingClientRect(), origin));
			}
		}

		const avoidRects = this.getCheckboxAvoidRects(fragments, origin);
		const geometry = computeLogicalBoxGeometry(svgRects, {
			maxRight: origin.maxSafeX,
			avoidRects
		});
		if (!geometry) return null;

		return { geometry, fragments };
	}

	private getEndpointMidY(
		arrow: ArrowIdentifierPosData,
		el: HTMLElement | null,
		offscreen: OffscreenPosition,
		boxGeometry: LogicalBoxGeometry | null,
		isEnd: boolean,
		origin: HostOrigin
	): number {
		if (boxGeometry) {
			return (boxGeometry.boundsRect.top + boxGeometry.boundsRect.bottom) / 2;
		}
		if (offscreen === 0 && el) {
			const rect = el.getBoundingClientRect();
			return rect.top - origin.top + rect.height / 2;
		}
		const pos = isEnd ? arrow.to : arrow.from;
		return this.resolveOffscreenY(pos, offscreen, origin.top);
	}

	private getElementOrOffscreenRect(
		arrow: ArrowIdentifierPosData,
		el: HTMLElement | null,
		offscreen: OffscreenPosition,
		isEnd: boolean,
		origin: HostOrigin,
		boxGeometry: LogicalBoxGeometry | null = null,
		referenceY?: number | null
	): Rect | null {
		if (offscreen === 0) {
			if (!el) return null;
			if (boxGeometry) {
				return resolveBoxAnchorRect(boxGeometry, referenceY);
			}
			const fallbackGeom = arrow.arrowData.isBox ? this.measureBoxEndpoint(el, arrow, origin) : null;
			if (fallbackGeom) {
				return resolveBoxAnchorRect(fallbackGeom.geometry, referenceY);
			}
			return this.domRectToSvgRect(el.getBoundingClientRect(), origin);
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
		origin: HostOrigin,
		startBoxGeometry: LogicalBoxGeometry | null = null,
		endBoxGeometry: LogicalBoxGeometry | null = null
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
		} else if (startBoxGeometry) {
			startY = (startBoxGeometry.boundsRect.top + startBoxGeometry.boundsRect.bottom) / 2;
		} else {
			if (!startEl) return null;
			const rect = startEl.getBoundingClientRect();
			startY = rect.top - origin.top + rect.height / 2;
		}

		let endY: number;
		if (endOffscreen !== 0) {
			endY = this.resolveOffscreenY(end.to, endOffscreen, origin.top);
		} else if (endBoxGeometry) {
			endY = (endBoxGeometry.boundsRect.top + endBoxGeometry.boundsRect.bottom) / 2;
		} else {
			if (!endEl) return null;
			const rect = endEl.getBoundingClientRect();
			endY = rect.top - origin.top + rect.height / 2;
		}

		return {
			startPoint: { x: marginX, y: startY },
			endPoint: { x: marginX, y: endY },
			textLeft
		};
	}

	findBoxElements(el: HTMLElement, arrowFrom?: number): HTMLElement[] {
		if (arrowFrom !== undefined) {
			const exactBoxes = Array.from(
				this.view.contentDOM.querySelectorAll(`[data-arrow-box-for="${arrowFrom}"]`)
			).filter((node): node is HTMLElement => node instanceof HTMLElement && node.isConnected);
			if (exactBoxes.length > 0) {
				return exactBoxes;
			}
		}

		const expectedOwner = arrowFrom !== undefined ? String(arrowFrom) : null;
		const isOwnedByDifferentEndpoint = (node: HTMLElement): boolean => {
			if (expectedOwner === null) return false;
			const owner = node.getAttribute("data-arrow-box-for");
			return owner !== null && owner !== expectedOwner;
		};

		let current: HTMLElement | null = el;
		while (current && !current.hasClass("cm-line")) {
			if (current.hasClass(constants.ARROW_BOX_CLASS) && !isOwnedByDifferentEndpoint(current)) {
				return [current];
			}
			current = current.parentElement;
		}

		const line = el.closest(".cm-line");
		if (!line) return [];

		const boxes = Array.from(line.querySelectorAll(`.${constants.ARROW_BOX_CLASS}`)).filter(
			(node): node is HTMLElement =>
				node instanceof HTMLElement && !isOwnedByDifferentEndpoint(node)
		);
		if (boxes.length === 0) return [];
		if (boxes.length === 1) return [boxes[0]];

		let closestBox: HTMLElement | null = null;
		let minDistance = Infinity;

		for (const box of boxes) {
			const distance = Math.abs(box.offsetLeft - el.offsetLeft);
			if (distance < minDistance) {
				minDistance = distance;
				closestBox = box;
			}
		}

		return closestBox ? [closestBox] : [];
	}

	findBoxElement(el: HTMLElement, arrowFrom?: number): HTMLElement | null {
		return this.findBoxElements(el, arrowFrom)[0] ?? null;
	}
}

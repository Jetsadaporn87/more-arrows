import { inspectorDisplay } from "./branchDisplay";
import { MarkdownPostProcessorContext, MarkdownRenderChild, MarkdownView, Workspace } from "obsidian";
import * as constants from "./consts";
import { ArrowsPluginSettings, LabelOrientation } from "./settings";
import { measureListTarget, visibleBoxRouter } from "./visibleBoxRouting";
import { ArrowRenderSpec, BoxRenderSpec, LabelLayoutHint, SvgOverlayRenderer } from "./svgOverlayRenderer";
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
import {
	analyzeDocumentSnapshot,
	DocumentAnalysisSnapshot,
	scanPlainTextArrowTokens
} from "./arrowDocumentOps";
import {
	ArrowIdentifierData,
	ArrowLineStyle,
	MarkerKind,
	OffscreenPosition,
	arrowSourceToArrowIdentifierData,
	colorToEffectiveColor,
	getEffectiveLabelOrientation,
	getStartEndMarkers
} from "./utils";

const SVG_NS = "http://www.w3.org/2000/svg";
const EXCLUDED_ANCESTOR_SELECTOR = [
	"code",
	"pre",
	"script",
	"style",
	"svg",
	".math",
	".MathJax",
	".frontmatter-container",
	".metadata-container",
	`.${constants.RV_TOKEN_CLASS}`,
	`.${constants.RV_BOX_CLASS}`
].join(", ");

class ArrowPreviewRenderChild extends MarkdownRenderChild {
	private onMount: () => void;

	constructor(containerEl: HTMLElement, onMount: () => void) {
		super(containerEl);
		this.onMount = onMount;
	}

	onload() {
		this.onMount();
	}
}

interface RvAnchorItem {
	el: HTMLElement;
	arrowData: ArrowIdentifierData;
	isBoxElement: boolean;
}

interface RvArrowCollection {
	identifier: string;
	start?: RvAnchorItem;
	ends: RvAnchorItem[];
	closings: RvAnchorItem[];
}

export interface RvHostOrigin {
	left: number;
	top: number;
	minSafeX: number;
	maxSafeX: number;
	contentLeft: number;
	contentRight: number;
}

export interface ReadingViewDebugSnapshot {
	connected: boolean;
	documentId: string | null;
	renderGeneration: number;
	awaitingFreshDom: boolean;
	hostClass: string;
	origin: RvHostOrigin | null;
	domAnchors: number;
	cachedArrows: number;
	docMetaArrows: number;
	specs: number;
	focusedArrow: string | null;
}

export interface ReadingViewDocumentContext {
	documentId: string | null;
	docText: string | null;
	snapshot?: DocumentAnalysisSnapshot | null;
}

export class ReadingViewDocumentState {
	documentId: string | null = null;
	generation = 0;
	anchorCache: Map<string, CachedArrowAnchor> = new Map();
	docArrowMeta: Map<string, DocArrowMeta> = new Map();
	docMetaDirty = true;
	docMetaResolved = false;
	lastDocText: string | null = null;
	lastAnalysisIncomplete = false;
	awaitingFreshDom = false;

	/**
	 * Synchronizes document ownership. Returns `true` when the bound document identity
	 * changed and cached/rendered state must be reset.
	 */
	syncDocument(nextDocumentId: string | null, hasFreshDom = false): boolean {
		const hadPreviousDoc = this.documentId !== null;
		if (nextDocumentId === this.documentId) {
			if (hasFreshDom) {
				this.awaitingFreshDom = false;
			}
			return false;
		}

		this.generation += 1;
		this.documentId = nextDocumentId;
		this.anchorCache.clear();
		this.docArrowMeta.clear();
		this.docMetaDirty = true;
		this.docMetaResolved = false;
		this.lastDocText = null;
		this.awaitingFreshDom = hadPreviousDoc && !hasFreshDom;
		return true;
	}

	markDomUpdated(): void {
		this.awaitingFreshDom = false;
	}

	clearCacheForSameDocument(): void {
		this.anchorCache.clear();
		this.docMetaDirty = true;
	}

	isAsyncCallbackValid(expectedGeneration: number, expectedDocumentId: string | null): boolean {
		return expectedGeneration === this.generation && expectedDocumentId === this.documentId;
	}

	updateDocMeta(docText: string | null | undefined, snapshot?: DocumentAnalysisSnapshot | null): void {
		if (typeof docText !== "string") return;
		if (!this.docMetaDirty && this.docMetaResolved && docText === this.lastDocText) {
			return;
		}

		const resolvedSnap = snapshot ?? analyzeDocumentSnapshot(docText);
		this.docArrowMeta = parseDocArrowMeta(docText, resolvedSnap);
		this.lastDocText = docText;
		this.lastAnalysisIncomplete = resolvedSnap.analysisIncomplete;
		this.docMetaDirty = false;
		this.docMetaResolved = true;

		for (const cachedId of Array.from(this.anchorCache.keys())) {
			if (!this.docArrowMeta.has(cachedId)) {
				this.anchorCache.delete(cachedId);
			}
		}
	}

	getRenderableArrowIds(domIds: Iterable<string>): string[] {
		if (this.awaitingFreshDom) {
			return [];
		}

		const candidates = new Set<string>();
		for (const id of domIds) {
			candidates.add(id);
		}
		for (const id of this.anchorCache.keys()) {
			candidates.add(id);
		}

		if (!this.docMetaResolved) {
			return Array.from(candidates);
		}

		const validIds: string[] = [];
		for (const id of candidates) {
			if (this.docArrowMeta.has(id)) {
				validIds.push(id);
			} else {
				this.anchorCache.delete(id);
			}
		}
		return validIds;
	}
}

interface CachedEndAnchor {
	arrowData: ArrowIdentifierData;
	rect: Rect;
	blockLeft: number | null;
}

interface CachedArrowAnchor {
	startArrowData?: ArrowIdentifierData;
	startRect?: Rect;
	startBlockLeft?: number | null;
	ends: CachedEndAnchor[];
	textLeft?: number;
}

interface DocArrowMeta {
	start: ArrowIdentifierData;
	ends: ArrowIdentifierData[];
	startBeforeEnd: boolean;
}

interface PendingRvMarginDraw {
	live: boolean;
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
}

export function parseDocArrowMeta(
	docText: string,
	snapshot?: DocumentAnalysisSnapshot | null
): Map<string, DocArrowMeta> {
	const groups = (snapshot ?? analyzeDocumentSnapshot(docText)).diagnosticsReport.groups;
	const result = new Map<string, DocArrowMeta>();
	for (const group of groups) {
		if (!group.start || group.ends.length === 0) continue;
		result.set(group.arrowId, {
			start: group.start.data,
			ends: group.ends.map((entry) => entry.open.data),
			startBeforeEnd: group.start.from <= group.ends[0].open.from
		});
	}
	return result;
}

export class ReadingViewInstance {
	private previewView: HTMLElement;
	private svgHost: HTMLElement;
	private svg: SVGSVGElement;
	private renderer: SvgOverlayRenderer;
	private getSettings: () => ArrowsPluginSettings;
	private onNodesAdded?: (root: HTMLElement) => void;
	private getDocumentContext?: () => ReadingViewDocumentContext;
	private resizeObserver: ResizeObserver | null = null;
	private mutationObserver: MutationObserver | null = null;
	private rafId: number | null = null;
	private isRendering = false;
	private docState: ReadingViewDocumentState = new ReadingViewDocumentState();
	private lastPreviewWidth = 0;
	private lastHostWidth = 0;
	private lastOrigin: RvHostOrigin | null = null;
	private lastSpecsCount = 0;
	private lastDomAnchorCount = 0;
	private collapseTimerId: number | null = null;
	private handleCollapseClick = (ev: MouseEvent) => {
		const target = ev.target instanceof Element ? ev.target : null;
		if (
			!target?.closest(
				".collapse-indicator, .heading-collapse-indicator, .list-collapse-indicator"
			)
		) {
			return;
		}
		const expectedGeneration = this.docState.generation;
		const expectedDocId = this.docState.documentId;
		this.clearCache();
		this.scheduleRender();
		if (this.collapseTimerId !== null) {
			window.clearTimeout(this.collapseTimerId);
		}
		this.collapseTimerId = window.setTimeout(() => {
			this.collapseTimerId = null;
			if (!this.docState.isAsyncCallbackValid(expectedGeneration, expectedDocId)) {
				return;
			}
			this.clearCache();
			this.scheduleRender();
		}, 60);
	};

	constructor(
		previewView: HTMLElement,
		getSettings: () => ArrowsPluginSettings,
		onNodesAdded?: (root: HTMLElement) => void,
		getDocumentContext?: () => ReadingViewDocumentContext
	) {
		this.previewView = previewView;
		this.getSettings = getSettings;
		this.onNodesAdded = onNodesAdded;
		this.getDocumentContext = getDocumentContext;

		const initialContext = getDocumentContext?.();
		if (initialContext) {
			this.docState.syncDocument(initialContext.documentId, true);
		}

		const sizer = previewView.querySelector(".markdown-preview-sizer");
		this.svgHost = sizer instanceof HTMLElement ? sizer : previewView;

		const svg = document.createElementNS(SVG_NS, "svg");
		svg.classList.add(constants.ARROW_SVG_CLASS);
		svg.setAttribute("aria-hidden", "true");
		this.svgHost.appendChild(svg);
		this.svg = svg;
		this.renderer = new SvgOverlayRenderer(svg);
		this.renderer.attachInteractionRoot(this.svgHost);

		this.setupObservers();
	}

	setDocumentContextProvider(getDocumentContext?: () => ReadingViewDocumentContext) {
		if (!getDocumentContext) return;
		this.getDocumentContext = getDocumentContext;
		const ctx = getDocumentContext();
		this.syncDocumentIdentity(ctx.documentId);
	}

	getBoundDocumentId(): string | null {
		return this.docState.documentId;
	}

	getRenderGeneration(): number {
		return this.docState.generation;
	}

	syncDocumentIdentity(nextDocumentId: string | null, hasFreshDom = false): boolean {
		const changed = this.docState.syncDocument(nextDocumentId, hasFreshDom);
		if (!changed) return false;

		this.cancelPendingRenderTimers();
		this.renderer.removeAllArrows();
		this.lastSpecsCount = 0;
		this.lastDomAnchorCount = 0;
		return true;
	}

	markDomUpdated() {
		this.docState.markDomUpdated();
	}

	clearCache() {
		this.docState.clearCacheForSameDocument();
	}

	private cancelPendingRenderTimers() {
		if (this.rafId !== null) {
			cancelAnimationFrame(this.rafId);
			this.rafId = null;
		}
		if (this.collapseTimerId !== null) {
			window.clearTimeout(this.collapseTimerId);
			this.collapseTimerId = null;
		}
	}

	isConnected(): boolean {
		return this.previewView.isConnected;
	}

	getDebugSnapshot(): ReadingViewDebugSnapshot {
		return {
			connected: this.isConnected(),
			documentId: this.docState.documentId,
			renderGeneration: this.docState.generation,
			awaitingFreshDom: this.docState.awaitingFreshDom,
			hostClass: this.svgHost.className,
			origin: this.lastOrigin,
			domAnchors: this.lastDomAnchorCount,
			cachedArrows: this.docState.anchorCache.size,
			docMetaArrows: this.docState.docArrowMeta.size,
			specs: this.lastSpecsCount,
			focusedArrow: this.renderer.getFocusedArrow()
		};
	}

	scheduleRender(expectedGeneration?: number, expectedDocId?: string | null) {
		const targetGeneration = expectedGeneration ?? this.docState.generation;
		const targetDocId = expectedDocId !== undefined ? expectedDocId : this.docState.documentId;
		if (!this.docState.isAsyncCallbackValid(targetGeneration, targetDocId)) {
			return;
		}
		if (this.rafId !== null) {
			cancelAnimationFrame(this.rafId);
		}
		this.rafId = requestAnimationFrame(() => {
			this.rafId = null;
			if (!this.docState.isAsyncCallbackValid(targetGeneration, targetDocId)) {
				return;
			}
			this.render(targetGeneration, targetDocId);
		});
	}

	destroy() {
		this.cancelPendingRenderTimers();
		this.previewView.removeEventListener("click", this.handleCollapseClick, true);
		if (this.resizeObserver) {
			this.resizeObserver.disconnect();
			this.resizeObserver = null;
		}
		if (this.mutationObserver) {
			this.mutationObserver.disconnect();
			this.mutationObserver = null;
		}
		this.docState.anchorCache.clear();
		this.docState.docArrowMeta.clear();
		this.renderer.destroy();
		this.svg.remove();
	}

	private observeHost() {
		if (this.resizeObserver) {
			this.resizeObserver.disconnect();
			this.resizeObserver.observe(this.svgHost);
			if (this.svgHost !== this.previewView) {
				this.resizeObserver.observe(this.previewView);
			}
		}

		if (this.mutationObserver) {
			this.mutationObserver.disconnect();
			this.mutationObserver.observe(this.svgHost, {
				childList: true,
				subtree: true,
				attributes: true,
				attributeFilter: ["class"],
				attributeOldValue: true
			});
		}
	}

	private ensureSvgAttached() {
		const sizer = this.previewView.querySelector(".markdown-preview-sizer");
		const targetHost = sizer instanceof HTMLElement ? sizer : this.previewView;
		const hostChanged = targetHost !== this.svgHost;

		if (hostChanged) {
			this.svgHost = targetHost;
		}

		if (!this.svg.isConnected || this.svg.parentElement !== this.svgHost) {
			this.svgHost.appendChild(this.svg);
		}

		if (hostChanged) {
			this.observeHost();
			this.renderer.attachInteractionRoot(this.svgHost);
		}

		this.mutationObserver?.takeRecords();
	}

	private syncBraceLayout = () => {
		this.renderer.syncNoteBraces?.(this.svgHost, this.getHostOrigin(), undefined, this.syncBraceLayout);
	};

	private setupObservers() {
		if (typeof ResizeObserver !== "undefined") {
			this.resizeObserver = new ResizeObserver(() => {
				const previewWidth = Math.round(this.previewView.getBoundingClientRect().width);
				const hostWidth = Math.round(this.svgHost.getBoundingClientRect().width);
				if (previewWidth === 0) return;

				const widthChanged =
					Math.abs(previewWidth - this.lastPreviewWidth) > 1 ||
					Math.abs(hostWidth - this.lastHostWidth) > 1;
				if (!widthChanged) return;

				if (this.lastPreviewWidth > 0) {
					this.docState.anchorCache.clear();
				}
				this.lastPreviewWidth = previewWidth;
				this.lastHostWidth = hostWidth;
				this.scheduleRender();
			});
		}

		this.previewView.addEventListener("click", this.handleCollapseClick, true);

		if (typeof MutationObserver !== "undefined") {
			this.mutationObserver = new MutationObserver((mutations) => {
				if (this.isRendering) return;

				let relevant = false;
				let collapseChanged = false;
				const toScan = new Set<HTMLElement>();

				for (const m of mutations) {
					const targetEl = m.target instanceof HTMLElement ? m.target : m.target.parentElement;
					if (
						m.target === this.svg ||
						this.svg.contains(m.target) ||
						targetEl?.closest(`.${constants.RV_TOKEN_CLASS}, .${constants.RV_BOX_CLASS}`)
					) {
						continue;
					}

					if (m.type === "attributes") {
						if (
							!(m.target instanceof HTMLElement) ||
							m.target === this.svgHost ||
							m.target.hasAttribute("data-arrow-id") ||
							m.target.classList.contains(constants.ARROW_BOX_CLASS) ||
							m.target.classList.contains(constants.ARROW_IDENTIFIER_PRETTIFIED_CIRCLE_CLASS)
						) {
							continue;
						}
						const hadCollapsed = Boolean(m.oldValue && /\bis-collapsed\b/.test(m.oldValue));
						const hasCollapsed = m.target.classList.contains("is-collapsed");
						if (hadCollapsed !== hasCollapsed) {
							collapseChanged = true;
							relevant = true;
						}
						continue;
					}

					relevant = true;
					for (const added of Array.from(m.addedNodes)) {
						if (added instanceof HTMLElement) {
							if (
								this.svg.contains(added) ||
								added.classList.contains(constants.RV_TOKEN_CLASS) ||
								added.classList.contains(constants.RV_BOX_CLASS)
							) {
								continue;
							}
							toScan.add(added);
						} else if (
							added instanceof Text &&
							m.target instanceof HTMLElement &&
							!this.svg.contains(m.target) &&
							!m.target.closest(`.${constants.RV_TOKEN_CLASS}, .${constants.RV_BOX_CLASS}`)
						) {
							toScan.add(m.target);
						}
					}
				}

				if (this.onNodesAdded && toScan.size > 0) {
					toScan.forEach((node) => this.onNodesAdded?.(node));
				}

				if (collapseChanged) {
					this.docState.anchorCache.clear();
				}

				if (relevant) {
					this.docState.markDomUpdated();
					this.mutationObserver?.takeRecords();
					this.scheduleRender();
				}
			});
		}

		this.observeHost();
	}

	private render(expectedGeneration?: number, expectedDocId?: string | null) {
		if (this.isRendering || !this.isConnected()) return;
		if (
			expectedGeneration !== undefined &&
			expectedDocId !== undefined &&
			!this.docState.isAsyncCallbackValid(expectedGeneration, expectedDocId)
		) {
			return;
		}

		const liveContext = this.getDocumentContext?.();
		if (liveContext && this.syncDocumentIdentity(liveContext.documentId)) {
			// Document identity changed; state and SVG were just reset. Wait for fresh DOM/next render.
			return;
		}

		this.isRendering = true;

		try {
			this.ensureSvgAttached();
			const previewRect = this.previewView.getBoundingClientRect();
			if (previewRect.width === 0 && previewRect.height === 0) return;

			const previewWidth = Math.round(previewRect.width);
			const hostWidth = Math.round(this.svgHost.getBoundingClientRect().width);
			if (
				this.lastPreviewWidth > 0 &&
				(Math.abs(previewWidth - this.lastPreviewWidth) > 1 ||
					Math.abs(hostWidth - this.lastHostWidth) > 1)
			) {
				this.docState.anchorCache.clear();
			}
			this.lastPreviewWidth = previewWidth;
			this.lastHostWidth = hostWidth;

			if (liveContext) {
				this.docState.updateDocMeta(liveContext.docText, liveContext.snapshot);
			}

			if (
				this.docState.awaitingFreshDom ||
				(this.docState.docMetaResolved && this.docState.docArrowMeta.size === 0)
			) {
				this.docState.anchorCache.clear();
				this.renderer.removeAllArrows();
				if (!this.docState.awaitingFreshDom && this.svgHost.querySelector("span.ma-note-brace")) {
					this.syncBraceLayout();
				}
				this.lastSpecsCount = 0;
				this.lastDomAnchorCount = 0;
				return;
			}

			const display = inspectorDisplay(this.svgHost, this.getSettings());
			const settings = display.config;
			const collections = this.collectAnchors();
			const origin = this.getHostOrigin();
			const visibleTop = previewRect.top - origin.top;
			const visibleBottom = previewRect.bottom - origin.top;
			const hostHeight = this.svgHost.scrollHeight;
			const routeLiveBoxes = visibleBoxRouter(this.svgHost, origin, settings.incrementalRouting !== false, settings.sharedBranchRouting !== false);
			const specs: ArrowRenderSpec[] = [];
			const boxSpecs: BoxRenderSpec[] = [];
			const pendingMargins: PendingRvMarginDraw[] = [];
			const marginTrackGroups = new Map<string, MarginTrackItem>();
			let minAnchorX = Infinity;

			const domMap = new Map<string, RvArrowCollection>();
			for (const col of collections) {
				domMap.set(col.identifier, col);
			}
			const allIds = this.docState.getRenderableArrowIds(domMap.keys());

			for (const id of allIds) {
				const domCol = domMap.get(id);
				let cached = this.docState.anchorCache.get(id);
				const docMeta = this.docState.docArrowMeta.get(id);

				let liveStartRect: Rect | null = null;
				let liveStartBoxGeom: LogicalBoxGeometry | null = null;
				let liveStartBlockLeft: number | null = null;
				if (domCol?.start) {
					if (domCol.start.isBoxElement) {
						liveStartBoxGeom = this.measureBoxGeometry(domCol.start.el, origin);
						if (liveStartBoxGeom) {
							liveStartRect = liveStartBoxGeom.boundsRect;
							liveStartBlockLeft = this.getBlockLeft(domCol.start.el, origin);
						}
					} else {
						const r = this.domRectToSvgRect(domCol.start.el.getBoundingClientRect(), origin);
						if (r.width > 0 || r.height > 0) {
							liveStartRect = r;
							liveStartBlockLeft = this.getBlockLeft(domCol.start.el, origin);
						}
					}
				}

				const liveEnds: Array<{
					item: RvAnchorItem;
					rect: Rect;
					boxGeom: LogicalBoxGeometry | null;
					blockLeft: number | null;
				}> = [];
				if (domCol) {
					for (const endItem of domCol.ends) {
						if (endItem.isBoxElement) {
							const boxGeom = this.measureBoxGeometry(endItem.el, origin);
							if (boxGeom) {
								liveEnds.push({
									item: endItem,
									rect: boxGeom.boundsRect,
									boxGeom,
									blockLeft: this.getBlockLeft(endItem.el, origin)
								});
							}
						} else {
							const r = this.domRectToSvgRect(endItem.el.getBoundingClientRect(), origin);
							if (r.width > 0 || r.height > 0) {
								liveEnds.push({
									item: endItem,
									rect: r,
									boxGeom: null,
									blockLeft: this.getBlockLeft(endItem.el, origin)
								});
							}
						}
					}
				}

				const startInDomButHidden = Boolean(domCol?.start && !liveStartRect);
				const hasAnyDomEnd = Boolean(domCol && domCol.ends.length > 0);
				const allDomEndsHidden = hasAnyDomEnd && liveEnds.length === 0;

				if (startInDomButHidden || allDomEndsHidden) {
					this.docState.anchorCache.delete(id);
					continue;
				}

				// A hidden sibling is still in DOM order. Do not compact its neighbours
				// into earlier branch slots or resurrect the hidden tip from cache.
				const partialFold = domCol && liveEnds.length < domCol.ends.length;
				if (partialFold) {
					this.docState.anchorCache.delete(id);
					cached = undefined;
				}

				// Prune stale cached-only arrows whose cached coordinates now fall below collapsed host height
				if (!domCol?.start && !hasAnyDomEnd && cached) {
					const staleStart = Boolean(cached.startRect && cached.startRect.top > hostHeight + 20);
					const staleEnds =
						cached.ends.length > 0 && cached.ends.every((e) => e.rect.top > hostHeight + 20);
					if (staleStart || staleEnds) {
						this.docState.anchorCache.delete(id);
						continue;
					}
				}

				if (liveStartRect || liveEnds.length > 0) {
					if (!cached) {
						cached = { ends: [] };
						this.docState.anchorCache.set(id, cached);
					}
					if (domCol?.start && liveStartRect) {
						cached.startArrowData = domCol.start.arrowData;
						cached.startRect = liveStartRect;
						cached.startBlockLeft = liveStartBlockLeft;
					}
					if (!partialFold && liveEnds.length > 0) {
						if (liveEnds.length >= cached.ends.length) {
							cached.ends = liveEnds.map((e) => ({
								arrowData: e.item.arrowData,
								rect: e.rect,
								blockLeft: e.blockLeft
							}));
						} else {
							for (const le of liveEnds) {
								let bestIdx = -1;
								let bestDist = 40;
								for (let idx = 0; idx < cached.ends.length; idx++) {
									const d = Math.abs(cached.ends[idx].rect.top - le.rect.top);
									if (d < bestDist) {
										bestDist = d;
										bestIdx = idx;
									}
								}
								const updated: CachedEndAnchor = {
									arrowData: le.item.arrowData,
									rect: le.rect,
									blockLeft: le.blockLeft
								};
								if (bestIdx >= 0) {
									cached.ends[bestIdx] = updated;
								} else {
									cached.ends.push(updated);
								}
							}
						}
					}
				}

				const effectiveStartData = domCol?.start?.arrowData ?? cached?.startArrowData ?? docMeta?.start;
				const hasEnds =
					(domCol?.ends.length ?? 0) > 0 ||
					(cached?.ends.length ?? 0) > 0 ||
					(docMeta?.ends.length ?? 0) > 0;
				const isResolved = Boolean(effectiveStartData && hasEnds);

				if (!isResolved || !effectiveStartData) {
					if (domCol) {
						this.applyUnresolvedState(domCol);
					}
					this.docState.anchorCache.delete(id);
					continue;
				}

				const effectiveColor = colorToEffectiveColor(effectiveStartData.color, settings);
				const startBoxColor = effectiveStartData.boxColor
					? colorToEffectiveColor(effectiveStartData.boxColor, settings)
					: effectiveColor;

				if (domCol) {
					const cycleItems: RvAnchorItem[] = [
						...(domCol.start ? [domCol.start] : []),
						...domCol.ends
					];
					cycleItems.forEach((item, index) => {
						const isStartItem = domCol.start === item;
						const endBranchIdx = isStartItem ? -1 : domCol.ends.indexOf(item);
						item.el.setAttribute("data-arrow-id", id);
						item.el.setAttribute("data-arrow-role", isStartItem ? "start" : "end");
						item.el.setAttribute(
							"data-arrow-branch",
							isStartItem ? "start" : String(Math.max(0, endBranchIdx))
						);
						if (item.isBoxElement) {
							const itemBoxColor = item.arrowData.boxColor
								? colorToEffectiveColor(item.arrowData.boxColor, settings)
								: startBoxColor;
							item.el.classList.add(constants.ARROW_BOX_CLASS);
							item.el.style.borderColor = "";
							item.el.style.setProperty("--ma-box-color", itemBoxColor);
						} else {
							item.el.classList.add(constants.ARROW_IDENTIFIER_PRETTIFIED_CIRCLE_CLASS);
							item.el.style.color = effectiveColor;
							item.el.style.display = "";
							if (item.el.textContent !== "●") {
								item.el.textContent = "●";
							}
							const nextDomItem =
								cycleItems.length > 1 ? cycleItems[(index + 1) % cycleItems.length] : null;
							const fallbackRect = isStartItem ? cached?.ends[0]?.rect : cached?.startRect;
							item.el.onclick = (ev: MouseEvent) => {
								if (!ev.altKey) {
									if (!item.el.closest(".more-arrows-connection-mode")) {
										return;
									}
									ev.preventDefault();
									ev.stopPropagation();
									const selectEv = new CustomEvent("more-arrows-dot-select", {
										bubbles: true,
										cancelable: true,
										detail: {
											arrowId: id,
											role: isStartItem ? "start" : "end",
											branchOrdinal:
												!isStartItem && endBranchIdx >= 0 ? endBranchIdx : null,
											clientX: ev.clientX,
											clientY: ev.clientY,
											hostType: "reading-view"
										}
									});
									item.el.dispatchEvent(selectEv);
									if (selectEv.defaultPrevented) {
										return;
									}
								}
								ev.preventDefault();
								if (nextDomItem && nextDomItem !== item) {
									nextDomItem.el.scrollIntoView({ behavior: "smooth", block: "center" });
								} else if (fallbackRect) {
									const targetTop = Math.max(
										0,
										fallbackRect.top - this.previewView.clientHeight / 2
									);
									this.previewView.scrollTo({ top: targetTop, behavior: "smooth" });
								}
							};
						}
					});

					for (const closing of domCol.closings) {
						closing.el.style.display = "none";
					}

					const opacityStr = effectiveStartData.opacity.toString();
					if (domCol.start?.isBoxElement && liveStartBoxGeom) {
						const sBoxColor = domCol.start.arrowData.boxColor
							? colorToEffectiveColor(domCol.start.arrowData.boxColor, settings)
							: startBoxColor;
						liveStartBoxGeom.lineRects.forEach((rect, lineIdx) => {
							boxSpecs.push({
								key: `rv-box::${id}::start::${lineIdx}`,
								arrowId: id,
								rect,
								color: sBoxColor,
								opacity: opacityStr
							});
						});
					}
					liveEnds.forEach((le, endIdx) => {
						if (!le.item.isBoxElement || !le.boxGeom) return;
						const eBoxColor = le.item.arrowData.boxColor
							? colorToEffectiveColor(le.item.arrowData.boxColor, settings)
							: startBoxColor;
						le.boxGeom.lineRects.forEach((rect, lineIdx) => {
							boxSpecs.push({
								key: `rv-box::${id}::end-${endIdx}::${lineIdx}`,
								arrowId: id,
								rect,
								color: eBoxColor,
								opacity: opacityStr
							});
						});
					});
				}

				const multiCount = Math.max(
					domCol?.ends.length ?? 0,
					cached?.ends.length ?? 0,
					docMeta?.ends.length ?? 0
				);
				if (multiCount === 0) continue;

				// Map each live end onto its matching cached index when partially virtualized
				const matchedLiveByIdx = new Map<number, (typeof liveEnds)[number]>();
				if (partialFold && domCol) {
					const byItem = new Map(liveEnds.map(e => [e.item,e]));
					domCol.ends.forEach((item,idx) => {
						const found = byItem.get(item);
						if (found) matchedLiveByIdx.set(idx,found);
					});
				} else if (liveEnds.length > 0) {
					if (!cached || liveEnds.length >= cached.ends.length) {
						liveEnds.forEach((le, i) => matchedLiveByIdx.set(i, le));
					} else {
						for (const le of liveEnds) {
							let bestIdx = 0;
							let bestDist = Infinity;
							for (let idx = 0; idx < cached.ends.length; idx++) {
								if (matchedLiveByIdx.has(idx)) continue;
								const d = Math.abs(cached.ends[idx].rect.top - le.rect.top);
								if (d < bestDist) {
									bestDist = d;
									bestIdx = idx;
								}
							}
							matchedLiveByIdx.set(bestIdx, le);
						}
					}
				}

				const originalType = effectiveStartData.type || constants.MARGIN;
				const labelOrientation = getEffectiveLabelOrientation(effectiveStartData, settings);
				const startIsLive = Boolean(domCol?.start && liveStartRect);

				for (let endIndex = 0; endIndex < multiCount; endIndex++) {
					const liveEnd = matchedLiveByIdx.get(endIndex);
					if (partialFold && !liveEnd && endIndex < (domCol?.ends.length ?? 0)) continue;
					const cachedEnd = cached?.ends[endIndex];
					const endArrowData =
						liveEnd?.item.arrowData ?? cachedEnd?.arrowData ?? docMeta?.ends[endIndex];
					if (!endArrowData) continue;
					const arrowType = display.type(originalType, multiCount > 1, Boolean(effectiveStartData.isBox || endArrowData.isBox));

					const endIsLive = Boolean(liveEnd);
					let edgeStartRect: Rect | null = null;
					let edgeStartOffscreen: OffscreenPosition = 0;
					let edgeStartEl: HTMLElement | null = null;
					let edgeStartBlockLeft: number | null = null;

					if (startIsLive && domCol?.start && liveStartRect) {
						edgeStartRect = liveStartRect;
						edgeStartEl = domCol.start.el;
						edgeStartBlockLeft = liveStartBlockLeft;
					} else if (cached?.startRect) {
						const invertedWithLiveEnd =
							endIsLive &&
							liveEnd &&
							docMeta &&
							((docMeta.startBeforeEnd && cached.startRect.top >= liveEnd.rect.top) ||
								(!docMeta.startBeforeEnd && cached.startRect.top <= liveEnd.rect.top));
						if (invertedWithLiveEnd) {
							delete cached.startRect;
							edgeStartOffscreen = docMeta.startBeforeEnd ? -1 : 1;
						} else {
							edgeStartRect = cached.startRect;
							edgeStartBlockLeft = cached.startBlockLeft ?? null;
						}
					} else {
						edgeStartOffscreen = docMeta?.startBeforeEnd === false ? 1 : -1;
					}

					let edgeEndRect: Rect | null = null;
					let edgeEndOffscreen: OffscreenPosition = 0;
					let edgeEndEl: HTMLElement | null = null;
					let edgeEndBlockLeft: number | null = null;

					if (endIsLive && liveEnd) {
						edgeEndRect = liveEnd.rect;
						edgeEndEl = liveEnd.item.el;
						edgeEndBlockLeft = liveEnd.blockLeft;
					} else if (cachedEnd) {
						const invertedWithLiveStart =
							startIsLive &&
							liveStartRect &&
							docMeta &&
							((docMeta.startBeforeEnd && cachedEnd.rect.top <= liveStartRect.top) ||
								(!docMeta.startBeforeEnd && cachedEnd.rect.top >= liveStartRect.top));
						if (invertedWithLiveStart) {
							edgeEndOffscreen = docMeta.startBeforeEnd ? 1 : -1;
						} else {
							edgeEndRect = cachedEnd.rect;
							edgeEndBlockLeft = cachedEnd.blockLeft;
						}
					} else {
						edgeEndOffscreen = docMeta?.startBeforeEnd === false ? -1 : 1;
					}

					// Never synthesize offscreen points for straight/diagonal arrows
					if (arrowType !== constants.MARGIN) {
						if (
							edgeStartOffscreen !== 0 ||
							edgeEndOffscreen !== 0 ||
							!edgeStartRect ||
							!edgeEndRect
						) {
							continue;
						}
						if ((!startIsLive || !endIsLive) && docMeta) {
							const wrongOrder = docMeta.startBeforeEnd
								? edgeStartRect.top > edgeEndRect.top + 8
								: edgeStartRect.top < edgeEndRect.top - 8;
							if (wrongOrder) {
								continue;
							}
						}
					} else {
						if (edgeStartOffscreen !== 0 && edgeStartOffscreen === edgeEndOffscreen) {
							continue;
						}

						const makeSyntheticRect = (y: number): Rect => ({
							left: origin.contentLeft,
							top: y - 4,
							right: origin.contentLeft + 8,
							bottom: y + 4,
							width: 8,
							height: 8
						});

						if (edgeStartOffscreen !== 0) {
							const y =
								edgeEndRect !== null
									? edgeStartOffscreen === -1
										? Math.min(visibleTop - 240, edgeEndRect.top - 120)
										: Math.max(visibleBottom + 240, edgeEndRect.bottom + 120)
									: edgeStartOffscreen === -1
										? visibleTop - 240
										: visibleBottom + 240;
							edgeStartRect = makeSyntheticRect(y);
						}

						if (edgeEndOffscreen !== 0) {
							const y =
								edgeStartRect !== null
									? edgeEndOffscreen === -1
										? Math.min(visibleTop - 240, edgeStartRect.top - 120)
										: Math.max(visibleBottom + 240, edgeStartRect.bottom + 120)
									: edgeEndOffscreen === -1
										? visibleTop - 240
										: visibleBottom + 240;
							edgeEndRect = makeSyntheticRect(y);
						}

						if (!edgeStartRect || !edgeEndRect) continue;
					}

					const { startMarker, endMarker } = getStartEndMarkers(
						effectiveStartData.arrowArrowhead,
						endArrowData.arrowArrowhead
					);

					let generated: GeneratedArrowPath | null = null;
					let labelHint: LabelLayoutHint | undefined;

					const routed = startIsLive && endIsLive && liveStartBoxGeom && liveEnd?.boxGeom &&
						(arrowType === constants.MARGIN || arrowType === constants.STRAIGHT)
						? routeLiveBoxes(liveStartBoxGeom, liveEnd.boxGeom, arrowType === constants.MARGIN, endIndex, `rv::${id}::${endIndex}`, multiCount > 1)
						: null;
					if (routed) {
						generated = routed;
					} else if (arrowType === constants.STRAIGHT) {
						const startRefY = edgeEndRect ? (edgeEndRect.top + edgeEndRect.bottom) / 2 : null;
						const endRefY = edgeStartRect ? (edgeStartRect.top + edgeStartRect.bottom) / 2 : null;
						const resolvedStartRect =
							startIsLive && liveStartBoxGeom
								? resolveBoxAnchorRect(liveStartBoxGeom, startRefY)
								: edgeStartRect;
						const resolvedEndRect =
							endIsLive && liveEnd?.boxGeom
								? resolveBoxAnchorRect(liveEnd.boxGeom, endRefY)
								: edgeEndRect;
						generated = buildStraightArrowPath(
							resolvedStartRect,
							resolvedEndRect,
							Boolean(effectiveStartData.isBox),
							Boolean(endArrowData.isBox)
						);
					} else if (arrowType === constants.DIAGONAL) {
						const startRefY = edgeEndRect ? (edgeEndRect.top + edgeEndRect.bottom) / 2 : null;
						const endRefY = edgeStartRect ? (edgeStartRect.top + edgeStartRect.bottom) / 2 : null;
						const resolvedStartRect =
							startIsLive && liveStartBoxGeom
								? resolveBoxAnchorRect(liveStartBoxGeom, startRefY)
								: edgeStartRect;
						const resolvedEndRect =
							endIsLive && liveEnd?.boxGeom
								? resolveBoxAnchorRect(liveEnd.boxGeom, endRefY)
								: edgeEndRect;
						const startLineRect = edgeStartEl ? this.getBlockRect(edgeStartEl, origin) : null;
						const endLineRect = edgeEndEl ? this.getBlockRect(edgeEndEl, origin) : null;
						const hasInterveningLine =
							edgeStartEl && edgeEndEl
								? this.hasInterveningContentBlock(edgeStartEl, edgeEndEl)
								: undefined;
						const startHasTextToRight = edgeStartEl
							? this.hasTextToRightOnSameVisualLine(
									edgeStartEl,
									startIsLive && liveStartBoxGeom ? resolvedStartRect : undefined,
									startIsLive && liveStartBoxGeom ? origin : undefined
								)
							: undefined;
						const endHasTextToRight = edgeEndEl
							? this.hasTextToRightOnSameVisualLine(
									edgeEndEl,
									endIsLive && liveEnd?.boxGeom ? resolvedEndRect : undefined,
									endIsLive && liveEnd?.boxGeom ? origin : undefined
								)
							: undefined;
						if (startIsLive && endIsLive && !effectiveStartData.isBox && !endArrowData.isBox && settings.diagonalArrowStyle === "fluid") {
								routeLiveBoxes.queue(`rv::${id}::${endIndex}`, resolvedStartRect, resolvedEndRect, multiCount > 1);
							}
							generated = routeLiveBoxes.diagonal(`rv::${id}::${endIndex}`, () => buildDiagonalArrowPath({
							startRect: resolvedStartRect,
							endRect: resolvedEndRect,
							startLineRect,
							endLineRect,
							contentRight: origin.contentRight,
							maxSafeX: origin.maxSafeX,
							style: settings.diagonalArrowStyle,
							startIsBox: effectiveStartData.isBox,
							endIsBox: endArrowData.isBox,
							multiIndex: endIndex,
							multiCount,
							hasInterveningLine,
							startHasTextToRight,
							endHasTextToRight
						}));
					} else {
						let textLeft = cached?.textLeft ?? origin.contentLeft;
						textLeft = Math.min(textLeft, origin.contentLeft);
						if (edgeStartBlockLeft !== null) textLeft = Math.min(textLeft, edgeStartBlockLeft);
						if (edgeEndBlockLeft !== null) textLeft = Math.min(textLeft, edgeEndBlockLeft);
						if (cached) {
							cached.textLeft = textLeft;
						}

						const gutterWidth = Math.max(0, textLeft - origin.minSafeX);
						const maxMarginX = textLeft - 8;
						const anchorGap = gutterWidth >= 40 ? 10 : Math.max(8, Math.min(10, gutterWidth * 0.25));
						const marginX = Math.min(maxMarginX, Math.max(origin.minSafeX + 4, textLeft - anchorGap));

						const startPoint: Point = {
							x: marginX,
							y: edgeStartRect.top + edgeStartRect.height / 2
						};
						const endPoint: Point = {
							x: marginX,
							y: edgeEndRect.top + edgeEndRect.height / 2
						};

						const lo = Math.min(startPoint.y, endPoint.y);
						const hi = Math.max(startPoint.y, endPoint.y);
						const existingGroup = marginTrackGroups.get(id);
						if (existingGroup) {
							existingGroup.minY = Math.min(existingGroup.minY, lo);
							existingGroup.maxY = Math.max(existingGroup.maxY, hi);
						} else {
							marginTrackGroups.set(id, {
								key: id,
								minY: lo,
								maxY: hi,
								explicitTrack: effectiveStartData.track
							});
						}
						minAnchorX = Math.min(minAnchorX, startPoint.x, endPoint.x);

						pendingMargins.push({
							listTarget: multiCount > 1 && settings.sharedBranchRouting !== false && !endArrowData.isBox
								? measureListTarget(edgeEndEl, origin) : undefined,
							live: startIsLive && endIsLive,
							key: `rv::${id}::${endIndex}`,
							arrowId: id,
							branchIndex: endIndex,
							groupKey: id,
							startPoint,
							endPoint,
							textLeft,
							explicitTrack: effectiveStartData.track,
							startOffscreen: edgeStartOffscreen,
							endOffscreen: edgeEndOffscreen,
							color: effectiveColor,
							opacity: effectiveStartData.opacity.toString(),
							lineStyle: effectiveStartData.lineStyle,
							startMarker: edgeStartOffscreen === 0 ? startMarker : null,
							endMarker: edgeEndOffscreen === 0 ? endMarker : null,
							label: effectiveStartData.label,
							labelOrientation
						});
						continue;
					}

					if (!generated) continue;

					if (!labelHint && (effectiveStartData.label || generated.segmentDx !== undefined)) {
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
						key: `rv::${id}::${endIndex}`,
						arrowId: id,
						branchIndex: endIndex,
						pathD: generated.d,
						color: effectiveColor,
						opacity: effectiveStartData.opacity.toString(),
						lineStyle: effectiveStartData.lineStyle,
						startMarker: edgeStartOffscreen === 0 ? startMarker : null,
						endMarker: edgeEndOffscreen === 0 ? endMarker : null,
						label: effectiveStartData.label,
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
					if (!item.startOffscreen && !item.endOffscreen && item.live) {
						routeLiveBoxes.share(item.key, {
							kind: "margin", start: item.startPoint, listTarget: item.listTarget,
							end: branchTips.get(item) ?? item.endPoint, lane: generated.labelPoint.x
						});
					}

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

			this.renderer.syncNoteBraces?.(this.svgHost, origin, undefined, this.syncBraceLayout);
			routeLiveBoxes.finish(specs, boxSpecs);
			this.renderer.syncBoxes(boxSpecs);
			this.renderer.syncArrows(specs, {
				minSafeX: origin.minSafeX,
				maxSafeX: origin.maxSafeX
			});
			this.lastOrigin = origin;
			this.lastSpecsCount = specs.length;
			this.lastDomAnchorCount = collections.reduce(
				(count, col) => count + (col.start ? 1 : 0) + col.ends.length,
				0
			);
		} finally {
			this.mutationObserver?.takeRecords();
			this.isRendering = false;
		}
	}

	setExternalSelection(arrowId: string | null) {
		this.renderer.setExternalSelection(arrowId);
	}

	private applyUnresolvedState(collection: RvArrowCollection) {
		const items: RvAnchorItem[] = [
			...(collection.start ? [collection.start] : []),
			...collection.ends,
			...collection.closings
		];

		for (const item of items) {
			item.el.removeAttribute("data-arrow-id");
			item.el.classList.remove("is-focused");
			if (item.isBoxElement) {
				item.el.classList.remove(constants.ARROW_BOX_CLASS);
				item.el.style.borderColor = "";
				item.el.style.removeProperty("--ma-box-color");
			} else {
				item.el.classList.remove(constants.ARROW_IDENTIFIER_PRETTIFIED_CIRCLE_CLASS);
				item.el.style.color = "";
				item.el.style.display = "";
				item.el.onclick = null;
				const raw = item.el.dataset.maRaw;
				if (raw && item.el.textContent !== raw) {
					item.el.textContent = raw;
				}
			}
		}
	}

	private collectAnchors(): RvArrowCollection[] {
		const selector = `.${constants.RV_TOKEN_CLASS}, .${constants.RV_BOX_CLASS}`;
		const elements = Array.from(this.svgHost.querySelectorAll(selector));
		const grouped: Record<string, RvArrowCollection> = {};

		for (const node of elements) {
			if (!(node instanceof HTMLElement)) continue;
			const source = node.dataset.maSource;
			if (!source) continue;

			const arrowData = arrowSourceToArrowIdentifierData(source);
			const id = arrowData.identifier;
			if (!id) continue;

			if (!(id in grouped)) {
				grouped[id] = { identifier: id, ends: [], closings: [] };
			}

			const item: RvAnchorItem = {
				el: node,
				arrowData,
				isBoxElement: node.classList.contains(constants.RV_BOX_CLASS)
			};

			if (arrowData.isBoxClosing) {
				grouped[id].closings.push(item);
			} else if (arrowData.isStart) {
				if (!grouped[id].start) {
					grouped[id].start = item;
				} else {
					grouped[id].ends.push(item);
				}
			} else {
				grouped[id].ends.push(item);
			}
		}

		return Object.values(grouped);
	}

	private getHostOrigin(): RvHostOrigin {
		const hostRect = this.svgHost.getBoundingClientRect();
		const isScrollHost = this.svgHost === this.previewView;
		const left = hostRect.left - (isScrollHost ? this.svgHost.scrollLeft : 0);
		const top = hostRect.top - (isScrollHost ? this.svgHost.scrollTop : 0);

		const scrollRect = this.previewView.getBoundingClientRect();
		const minSafeX = scrollRect.left - left + 5;
		const maxSafeX = scrollRect.right - left - 5;

		const sectionEl = this.svgHost.querySelector(".markdown-preview-section");
		const contentEl = sectionEl instanceof HTMLElement ? sectionEl : this.svgHost;
		const contentRect = contentEl.getBoundingClientRect();
		const cs = window.getComputedStyle(contentEl);
		const padLeft = parseFloat(cs.paddingLeft) || 0;
		const padRight = parseFloat(cs.paddingRight) || 0;

		let contentLeft = contentRect.left + padLeft - left;
		let contentRight = contentRect.right - padRight - left;
		if (contentRight <= contentLeft) {
			contentLeft = contentRect.left - left;
			contentRight = contentRect.right - left;
		}

		// Measure true text column bounds once per frame from visible blocks
		const blockBounds = this.measureVisibleBlockColumnBounds(left);
		if (blockBounds) {
			contentLeft = blockBounds.left;
			contentRight = blockBounds.right;
		}

		return { left, top, minSafeX, maxSafeX, contentLeft, contentRight };
	}

	private measureVisibleBlockColumnBounds(originLeft: number): { left: number; right: number } | null {
		const allBlocks = Array.from(
			this.svgHost.querySelectorAll("p, h1, h2, h3, h4, h5, h6, li, blockquote, pre")
		);
		if (allBlocks.length === 0) return null;

		const measureSet = (candidates: Element[]): { left: number; right: number } | null => {
			let minLeft = Infinity;
			let maxRight = -Infinity;

			for (const node of candidates) {
				if (!(node instanceof HTMLElement)) continue;
				const rect = node.getBoundingClientRect();
				if (rect.width <= 0 || rect.height <= 0) continue;

				const blockCs = window.getComputedStyle(node);
				const blockPadLeft = parseFloat(blockCs.paddingLeft) || 0;
				const blockPadRight = parseFloat(blockCs.paddingRight) || 0;

				const blockLeft = rect.left + blockPadLeft - originLeft;
				const blockRight = rect.right - blockPadRight - originLeft;
				if (blockRight <= blockLeft) continue;

				if (blockLeft < minLeft) minLeft = blockLeft;
				if (blockRight > maxRight) maxRight = blockRight;
			}

			if (!Number.isFinite(minLeft) || !Number.isFinite(maxRight) || maxRight <= minLeft) {
				return null;
			}
			return { left: minLeft, right: maxRight };
		};

		// Prefer top-level paragraphs/headings outside lists, quotes, or callouts
		const plainBlocks = allBlocks.filter(
			(el) =>
				el instanceof HTMLElement &&
				el.matches("p, h1, h2, h3, h4, h5, h6") &&
				!el.closest("li, blockquote, .callout, td, th")
		);

		return measureSet(plainBlocks) ?? measureSet(allBlocks);
	}

	private getCheckboxAvoidRects(el: HTMLElement, origin: RvHostOrigin): Rect[] {
		const li = el.closest("li.task-list-item");
		if (!(li instanceof HTMLElement)) return [];

		const avoidRects: Rect[] = [];
		const checkboxes = Array.from(li.querySelectorAll("input.task-list-item-checkbox, input[type='checkbox']"));
		for (const cb of checkboxes) {
			if (!(cb instanceof HTMLElement) || cb.closest("li") !== li) continue;
			const rect = cb.getBoundingClientRect();
			if (rect.width > 0 && rect.height > 0) {
				avoidRects.push(this.domRectToSvgRect(rect, origin));
			}
		}
		return avoidRects;
	}

	private measureBoxGeometry(el: HTMLElement, origin: RvHostOrigin): LogicalBoxGeometry | null {
		const svgRects: Rect[] = [];
		const clientRects = Array.from(el.getClientRects());
		if (clientRects.length > 0) {
			for (const r of clientRects) {
				svgRects.push(this.domRectToSvgRect(r, origin));
			}
		} else {
			svgRects.push(this.domRectToSvgRect(el.getBoundingClientRect(), origin));
		}

		const avoidRects = this.getCheckboxAvoidRects(el, origin);
		return computeLogicalBoxGeometry(svgRects, {
			maxRight: origin.maxSafeX,
			avoidRects
		});
	}

	private domRectToSvgRect(rect: DOMRect, origin: RvHostOrigin): Rect {
		return {
			left: rect.left - origin.left,
			top: rect.top - origin.top,
			right: rect.right - origin.left,
			bottom: rect.bottom - origin.top,
			width: rect.width,
			height: rect.height
		};
	}

	private getBlockElement(el: HTMLElement): HTMLElement | null {
		const block = el.closest("p, li, td, th, blockquote, h1, h2, h3, h4, h5, h6");
		return block instanceof HTMLElement ? block : null;
	}

	private getBlockLeft(el: HTMLElement, origin: RvHostOrigin): number | null {
		const block = this.getBlockElement(el);
		if (!block) return null;
		const rect = block.getBoundingClientRect();
		if (rect.width <= 0) return null;
		const padLeft = parseFloat(window.getComputedStyle(block).paddingLeft) || 0;
		return rect.left + padLeft - origin.left;
	}

	private getBlockRect(el: HTMLElement, origin: RvHostOrigin): Rect | null {
		const block = this.getBlockElement(el);
		if (!block) return null;
		const rect = block.getBoundingClientRect();
		if (rect.width <= 0 && rect.height <= 0) return null;
		return this.domRectToSvgRect(rect, origin);
	}

	private hasInterveningContentBlock(startEl: HTMLElement, endEl: HTMLElement): boolean | undefined {
		const startBlock = this.getBlockElement(startEl);
		const endBlock = this.getBlockElement(endEl);
		if (!startBlock || !endBlock) return undefined;
		if (startBlock === endBlock) return false;

		const blocks = Array.from(
			this.svgHost.querySelectorAll("p, li, td, th, blockquote, h1, h2, h3, h4, h5, h6, pre")
		);
		const startIdx = blocks.indexOf(startBlock);
		const endIdx = blocks.indexOf(endBlock);
		if (startIdx === -1 || endIdx === -1) return undefined;

		const fromIdx = Math.min(startIdx, endIdx);
		const toIdx = Math.max(startIdx, endIdx);
		for (let i = fromIdx + 1; i < toIdx; i++) {
			const block = blocks[i];
			if (!(block instanceof HTMLElement)) continue;
			if (
				startBlock.contains(block) ||
				block.contains(startBlock) ||
				endBlock.contains(block) ||
				block.contains(endBlock)
			) {
				continue;
			}
			if ((block.textContent ?? "").trim().length > 0 && block.getBoundingClientRect().height > 0) {
				return true;
			}
		}
		return false;
	}

	private hasTextToRightOnSameVisualLine(
		targetEl: HTMLElement,
		anchorRect?: Rect,
		origin?: RvHostOrigin
	): boolean | undefined {
		const block = this.getBlockElement(targetEl);
		if (!block) return undefined;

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

		const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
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
}

export class ReadingViewArrowsManager {
	private getSettings: () => ArrowsPluginSettings;
	private workspace: Workspace;
	private instances: Map<HTMLElement, ReadingViewInstance>;
	private refreshRafId: number | null = null;
	private refreshTimeoutId: number | null = null;

	constructor(workspace: Workspace, getSettings: () => ArrowsPluginSettings) {
		this.workspace = workspace;
		this.getSettings = getSettings;
		this.instances = new Map();
	}

	private tokenizeAndWrap(root: HTMLElement): boolean {
		const found = this.tokenizeElement(root);
		this.wrapBoxesInElement(root);
		return found;
	}

	scheduleRefreshAll() {
		if (this.refreshRafId !== null) {
			cancelAnimationFrame(this.refreshRafId);
		}
		this.refreshRafId = requestAnimationFrame(() => {
			this.refreshRafId = null;
			this.refreshAll(false);
		});

		if (this.refreshTimeoutId !== null) {
			window.clearTimeout(this.refreshTimeoutId);
		}
		this.refreshTimeoutId = window.setTimeout(() => {
			this.refreshTimeoutId = null;
			this.refreshAll(true);
		}, 120);
	}

	handleFileOpen() {
		this.pruneDisconnected();

		this.workspace.iterateAllLeaves((leaf) => {
			if (!(leaf.view instanceof MarkdownView)) return;
			const view = leaf.view;
			const previewView = view.containerEl.querySelector(".markdown-preview-view");
			if (!(previewView instanceof HTMLElement)) return;

			const existing = this.instances.get(previewView);
			const nextDocId = view.file?.path ?? null;
			const getDocCtx = (): ReadingViewDocumentContext => ({
				documentId: view.file?.path ?? null,
				docText: view.getViewData()
			});

			if (existing && existing.isConnected()) {
				existing.setDocumentContextProvider(getDocCtx);
				existing.syncDocumentIdentity(nextDocId, false);
			}
		});

		this.scheduleRefreshAll();
	}

	invalidateCaches(filePath?: string) {
		this.instances.forEach((instance) => {
			if (filePath === undefined || instance.getBoundDocumentId() === null || instance.getBoundDocumentId() === filePath) {
				instance.clearCache();
			}
		});
	}

	setExternalSelection(arrowId: string | null) {
		this.pruneDisconnected();
		this.instances.forEach((instance) => {
			instance.setExternalSelection(arrowId);
		});
	}

	getDebugSnapshots(): ReadingViewDebugSnapshot[] {
		this.pruneDisconnected();
		return Array.from(this.instances.values()).map((instance) => instance.getDebugSnapshot());
	}

	postProcess(el: HTMLElement, ctx: MarkdownPostProcessorContext) {
		const sourcePath = ctx?.sourcePath || null;
		const previewView = el.closest(".markdown-preview-view");
		if (previewView instanceof HTMLElement && sourcePath) {
			const existing = this.instances.get(previewView);
			if (existing && existing.isConnected()) {
				existing.syncDocumentIdentity(sourcePath, true);
			}
		}

		const hasTokens = this.tokenizeAndWrap(el);
		if (!hasTokens) return;

		if (previewView instanceof HTMLElement) {
			const instance = this.ensureInstance(previewView);
			if (sourcePath) {
				instance.syncDocumentIdentity(sourcePath, true);
			}
			instance.scheduleRender();
			return;
		}

		this.scheduleRefreshAll();
		ctx.addChild(
			new ArrowPreviewRenderChild(el, () => {
				const pv = el.closest(".markdown-preview-view");
				if (pv instanceof HTMLElement) {
					const existing = this.instances.get(pv);
					if (
						existing &&
						sourcePath &&
						existing.getBoundDocumentId() !== null &&
						existing.getBoundDocumentId() !== sourcePath
					) {
						// Stale render child from a previous document in a reused preview leaf
						return;
					}
					const instance = this.ensureInstance(pv);
					if (sourcePath) {
						instance.syncDocumentIdentity(sourcePath, true);
					}
					instance.scheduleRender();
				} else {
					this.scheduleRefreshAll();
				}
			})
		);
	}

	redrawInspectorPreview(view: MarkdownView) {
		const preview = view.containerEl.querySelector<HTMLElement>(".markdown-preview-view");
		if (preview) this.instances.get(preview)?.scheduleRender();
	}

	refreshAll(allowCachedDomRelease = false) {
		this.pruneDisconnected();

		this.workspace.iterateAllLeaves((leaf) => {
			if (!(leaf.view instanceof MarkdownView)) return;
			const view = leaf.view;
			const previewView = view.containerEl.querySelector(".markdown-preview-view");
			if (!(previewView instanceof HTMLElement)) return;

			const getDocCtx = (): ReadingViewDocumentContext => ({
				documentId: view.file?.path ?? null,
				docText: view.getViewData()
			});

			const instance = this.ensureInstance(previewView, getDocCtx);
			instance.syncDocumentIdentity(view.file?.path ?? null, allowCachedDomRelease);
			if (allowCachedDomRelease) {
				instance.markDomUpdated();
			}

			const scanRoot =
				(previewView.querySelector(".markdown-preview-sizer") as HTMLElement | null) ?? previewView;
			this.tokenizeAndWrap(scanRoot);

			instance.scheduleRender();
		});

		this.instances.forEach((instance) => {
			if (allowCachedDomRelease) {
				instance.markDomUpdated();
			}
			instance.scheduleRender();
		});
	}

	destroyAll() {
		if (this.refreshRafId !== null) {
			cancelAnimationFrame(this.refreshRafId);
			this.refreshRafId = null;
		}
		if (this.refreshTimeoutId !== null) {
			window.clearTimeout(this.refreshTimeoutId);
			this.refreshTimeoutId = null;
		}
		this.instances.forEach((instance) => instance.destroy());
		this.instances.clear();
	}

	private ensureInstance(
		previewView: HTMLElement,
		getDocumentContext?: () => ReadingViewDocumentContext
	): ReadingViewInstance {
		this.pruneDisconnected();
		const existing = this.instances.get(previewView);
		if (existing && existing.isConnected()) {
			existing.setDocumentContextProvider(getDocumentContext);
			return existing;
		}
		if (existing) {
			existing.destroy();
			this.instances.delete(previewView);
		}
		const created = new ReadingViewInstance(
			previewView,
			this.getSettings,
			(node) => this.tokenizeAndWrap(node),
			getDocumentContext
		);
		this.instances.set(previewView, created);
		return created;
	}

	private pruneDisconnected() {
		for (const [el, instance] of Array.from(this.instances.entries())) {
			if (!instance.isConnected()) {
				instance.destroy();
				this.instances.delete(el);
			}
		}
	}

	private unwrapTagAnchorsInsideBraces(root: HTMLElement) {
		const tagLinks = Array.from(root.querySelectorAll("a.tag"));
		for (const link of tagLinks) {
			if (!(link instanceof HTMLElement) || !link.isConnected) continue;
			if (link.closest(EXCLUDED_ANCESTOR_SELECTOR)) continue;
			const parent = link.parentElement;
			if (!parent) continue;

			let beforeText = "";
			let afterText = "";
			let seen = false;
			for (const child of Array.from(parent.childNodes)) {
				if (child === link) {
					seen = true;
					continue;
				}
				const text = child.textContent ?? "";
				if (!seen) {
					beforeText += text;
				} else {
					afterText += text;
				}
			}

			if (beforeText.lastIndexOf("{") > beforeText.lastIndexOf("}") && afterText.includes("}")) {
				parent.replaceChild(document.createTextNode(link.textContent ?? ""), link);
				parent.normalize();
			}
		}
	}

	private tokenizeElement(root: HTMLElement): boolean {
		this.unwrapTagAnchorsInsideBraces(root);
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		const textNodes: Text[] = [];
		let node: Node | null;
		while ((node = walker.nextNode())) {
			if (!(node instanceof Text)) continue;
			const value = node.nodeValue;
			if (!value || !value.includes("{") || !value.includes("}")) continue;
			const parentEl = node.parentElement;
			if (!parentEl || parentEl.closest(EXCLUDED_ANCESTOR_SELECTOR)) continue;
			textNodes.push(node);
		}

		let foundAny = false;
		for (const textNode of textNodes) {
			const text = textNode.nodeValue || "";
			const tokens = scanPlainTextArrowTokens(text);
			if (tokens.length === 0) continue;

			let lastIndex = 0;
			const fragment = document.createDocumentFragment();
			foundAny = true;

			for (const token of tokens) {
				if (token.from > lastIndex) {
					fragment.appendChild(document.createTextNode(text.slice(lastIndex, token.from)));
				}

				const span = document.createElement("span");
				span.className = constants.RV_TOKEN_CLASS;
				span.dataset.maSource = token.raw.slice(1, -1);
				span.dataset.maRaw = token.raw;
				span.textContent = token.raw;
				fragment.appendChild(span);

				lastIndex = token.to;
			}

			if (lastIndex < text.length) {
				fragment.appendChild(document.createTextNode(text.slice(lastIndex)));
			}
			textNode.parentNode?.replaceChild(fragment, textNode);
		}

		return foundAny;
	}

	private wrapBoxesInElement(root: HTMLElement) {
		const tokens = Array.from(root.querySelectorAll(`.${constants.RV_TOKEN_CLASS}`));
		const openBoxes = new Map<string, HTMLElement[]>();

		for (const node of tokens) {
			if (!(node instanceof HTMLElement) || !node.isConnected) continue;
			const source = node.dataset.maSource;
			if (!source) continue;
			const data = arrowSourceToArrowIdentifierData(source);
			if (!data.identifier) continue;

			if (data.isBox && !data.isBoxClosing) {
				const queue = openBoxes.get(data.identifier) || [];
				queue.push(node);
				openBoxes.set(data.identifier, queue);
			} else if (data.isBoxClosing) {
				const queue = openBoxes.get(data.identifier);
				if (!queue || queue.length === 0) continue;
				const openToken = queue.shift();
				if (!openToken || !openToken.isConnected) continue;

				if (openToken.parentNode && openToken.parentNode === node.parentNode) {
					try {
						const range = document.createRange();
						range.setStartAfter(openToken);
						range.setEndBefore(node);
						const contents = range.extractContents();

						const boxSpan = document.createElement("span");
						boxSpan.className = constants.RV_BOX_CLASS;
						boxSpan.dataset.maSource = openToken.dataset.maSource || "";
						boxSpan.dataset.maRaw = openToken.dataset.maRaw || "";
						boxSpan.appendChild(contents);

						openToken.parentNode.insertBefore(boxSpan, openToken);
						openToken.remove();
						node.remove();
					} catch {
						// Leave tokens untouched if DOM range cannot be extracted cleanly
					}
				}
			}
		}
	}
}

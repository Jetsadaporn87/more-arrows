import { MarkdownPostProcessorContext, MarkdownView, Workspace } from "obsidian";
import * as constants from "./consts";
import { ArrowsPluginSettings } from "./settings";
import { ArrowRenderSpec, SvgOverlayRenderer } from "./svgOverlayRenderer";
import {
	GeneratedArrowPath,
	Point,
	Rect,
	buildDiagonalArrowPath,
	buildMarginArrowPath,
	buildStraightArrowPath
} from "./svgPathGenerator";
import {
	ArrowIdentifierData,
	arrowSourceToArrowIdentifierData,
	colorToEffectiveColor,
	getStartEndMarkers
} from "./utils";

const SVG_NS = "http://www.w3.org/2000/svg";
const ARROW_SOURCE_REGEX = /{([^{}]+)}/g;
const EXCLUDED_ANCESTOR_SELECTOR = [
	"code",
	"pre",
	"script",
	"style",
	"svg",
	".math",
	".MathJax",
	`.${constants.RV_TOKEN_CLASS}`,
	`.${constants.RV_BOX_CLASS}`
].join(", ");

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

interface RvHostOrigin {
	left: number;
	top: number;
	minSafeX: number;
	maxSafeX: number;
	contentLeft: number;
	contentRight: number;
}

class ReadingViewInstance {
	private previewView: HTMLElement;
	private svgHost: HTMLElement;
	private svg: SVGSVGElement;
	private renderer: SvgOverlayRenderer;
	private getSettings: () => ArrowsPluginSettings;
	private resizeObserver: ResizeObserver | null = null;
	private mutationObserver: MutationObserver | null = null;
	private rafId: number | null = null;
	private isRendering = false;

	constructor(previewView: HTMLElement, getSettings: () => ArrowsPluginSettings) {
		this.previewView = previewView;
		this.getSettings = getSettings;

		const sizer = previewView.querySelector(".markdown-preview-sizer");
		this.svgHost = sizer instanceof HTMLElement ? sizer : previewView;

		const svg = document.createElementNS(SVG_NS, "svg");
		svg.classList.add(constants.ARROW_SVG_CLASS);
		svg.setAttribute("aria-hidden", "true");
		this.svgHost.appendChild(svg);
		this.svg = svg;
		this.renderer = new SvgOverlayRenderer(svg);

		this.setupObservers();
	}

	isConnected(): boolean {
		return this.previewView.isConnected && this.svg.isConnected;
	}

	scheduleRender() {
		if (this.rafId !== null) {
			cancelAnimationFrame(this.rafId);
		}
		this.rafId = requestAnimationFrame(() => {
			this.rafId = null;
			this.render();
		});
	}

	destroy() {
		if (this.rafId !== null) {
			cancelAnimationFrame(this.rafId);
			this.rafId = null;
		}
		if (this.resizeObserver) {
			this.resizeObserver.disconnect();
			this.resizeObserver = null;
		}
		if (this.mutationObserver) {
			this.mutationObserver.disconnect();
			this.mutationObserver = null;
		}
		this.renderer.removeAllArrows();
		this.svg.remove();
	}

	private setupObservers() {
		if (typeof ResizeObserver !== "undefined") {
			this.resizeObserver = new ResizeObserver(() => {
				this.scheduleRender();
			});
			this.resizeObserver.observe(this.svgHost);
			if (this.svgHost !== this.previewView) {
				this.resizeObserver.observe(this.previewView);
			}
		}

		if (typeof MutationObserver !== "undefined") {
			this.mutationObserver = new MutationObserver((mutations) => {
				if (this.isRendering) return;
				const relevant = mutations.some((m) => m.target !== this.svg && !this.svg.contains(m.target));
				if (relevant) {
					this.scheduleRender();
				}
			});
			this.mutationObserver.observe(this.svgHost, { childList: true, subtree: false });
		}
	}

	private render() {
		if (this.isRendering || !this.isConnected()) return;
		this.isRendering = true;

		try {
			const settings = this.getSettings();
			const collections = this.collectAnchors();
			const origin = this.getHostOrigin();
			const specs: ArrowRenderSpec[] = [];

			for (const collection of collections) {
				const start = collection.start;
				const isResolved = Boolean(start && collection.ends.length > 0);

				if (!isResolved || !start) {
					this.applyUnresolvedState(collection);
					continue;
				}

				const effectiveColor = colorToEffectiveColor(start.arrowData.color, settings);
				const startBoxColor = start.arrowData.boxColor
					? colorToEffectiveColor(start.arrowData.boxColor, settings)
					: effectiveColor;

				const cycleItems: RvAnchorItem[] = [start, ...collection.ends];
				cycleItems.forEach((item, index) => {
					const nextItem = cycleItems[(index + 1) % cycleItems.length];
					if (item.isBoxElement) {
						const itemBoxColor = item.arrowData.boxColor
							? colorToEffectiveColor(item.arrowData.boxColor, settings)
							: startBoxColor;
						item.el.classList.add(constants.ARROW_BOX_CLASS);
						item.el.style.borderColor = itemBoxColor;
					} else {
						item.el.classList.add(constants.ARROW_IDENTIFIER_PRETTIFIED_CIRCLE_CLASS);
						item.el.style.color = effectiveColor;
						item.el.style.display = "";
						if (item.el.textContent !== "●") {
							item.el.textContent = "●";
						}
						item.el.onclick = (ev: MouseEvent) => {
							ev.preventDefault();
							nextItem.el.scrollIntoView({ behavior: "smooth", block: "center" });
						};
					}
				});

				for (const closing of collection.closings) {
					closing.el.style.display = "none";
				}

				const multiCount = collection.ends.length;
				for (let endIndex = 0; endIndex < multiCount; endIndex++) {
					const end = collection.ends[endIndex];
					const startRect = this.domRectToSvgRect(start.el.getBoundingClientRect(), origin);
					const endRect = this.domRectToSvgRect(end.el.getBoundingClientRect(), origin);

					if (startRect.width === 0 && startRect.height === 0) continue;
					if (endRect.width === 0 && endRect.height === 0) continue;

					const { startMarker, endMarker } = getStartEndMarkers(
						start.arrowData.arrowArrowhead,
						end.arrowData.arrowArrowhead
					);

					const arrowType = start.arrowData.type || constants.MARGIN;
					let generated: GeneratedArrowPath | null = null;

					if (arrowType === constants.STRAIGHT) {
						generated = buildStraightArrowPath(
							startRect,
							endRect,
							Boolean(start.arrowData.isBox),
							Boolean(end.arrowData.isBox)
						);
					} else if (arrowType === constants.DIAGONAL) {
						const startLineRect = this.getBlockRect(start.el, origin);
						const endLineRect = this.getBlockRect(end.el, origin);
						generated = buildDiagonalArrowPath({
							startRect,
							endRect,
							startLineRect,
							endLineRect,
							contentRight: origin.contentRight,
							maxSafeX: origin.maxSafeX,
							style: settings.diagonalArrowStyle,
							startIsBox: start.arrowData.isBox,
							endIsBox: end.arrowData.isBox,
							multiIndex: endIndex,
							multiCount
						});
					} else {
						const startBlockLeft = this.getBlockLeft(start.el, origin);
						const endBlockLeft = this.getBlockLeft(end.el, origin);
						let textLeft = origin.contentLeft;
						if (startBlockLeft !== null) textLeft = Math.min(textLeft, startBlockLeft);
						if (endBlockLeft !== null) textLeft = Math.min(textLeft, endBlockLeft);

						const gutterWidth = Math.max(0, textLeft - origin.minSafeX);
						const anchorGap = gutterWidth >= 40 ? 10 : Math.min(6, Math.max(3, gutterWidth * 0.22));
						const marginX = Math.max(origin.minSafeX + 4, textLeft - anchorGap);

						const startPoint: Point = {
							x: marginX,
							y: start.arrowData.isBox ? startRect.bottom : startRect.top + startRect.height / 2
						};
						const endPoint: Point = {
							x: marginX,
							y: end.arrowData.isBox ? endRect.top : endRect.top + endRect.height / 2
						};

						generated = buildMarginArrowPath(startPoint, endPoint, {
							minSafeX: origin.minSafeX,
							track: start.arrowData.track ?? 0,
							startOffscreen: 0,
							endOffscreen: 0
						});
					}

					if (!generated) continue;

					specs.push({
						key: `rv::${collection.identifier}::${endIndex}`,
						pathD: generated.d,
						color: effectiveColor,
						opacity: start.arrowData.opacity.toString(),
						startMarker,
						endMarker,
						label: start.arrowData.label,
						labelPoint: generated.labelPoint
					});
				}
			}

			this.renderer.syncArrows(specs, {
				minSafeX: origin.minSafeX,
				maxSafeX: origin.maxSafeX
			});
		} finally {
			this.isRendering = false;
		}
	}

	private applyUnresolvedState(collection: RvArrowCollection) {
		const items: RvAnchorItem[] = [
			...(collection.start ? [collection.start] : []),
			...collection.ends,
			...collection.closings
		];

		for (const item of items) {
			if (item.isBoxElement) {
				item.el.classList.remove(constants.ARROW_BOX_CLASS);
				item.el.style.borderColor = "";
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
				if (grouped[id].start && arrowData.isBox) {
					grouped[id].ends.push(item);
				} else {
					grouped[id].start = item;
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

		return { left, top, minSafeX, maxSafeX, contentLeft, contentRight };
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
		return rect.left - origin.left;
	}

	private getBlockRect(el: HTMLElement, origin: RvHostOrigin): Rect | null {
		const block = this.getBlockElement(el);
		if (!block) return null;
		const rect = block.getBoundingClientRect();
		if (rect.width <= 0 && rect.height <= 0) return null;
		return this.domRectToSvgRect(rect, origin);
	}
}

export class ReadingViewArrowsManager {
	private getSettings: () => ArrowsPluginSettings;
	private workspace: Workspace;
	private instances: Map<HTMLElement, ReadingViewInstance>;

	constructor(workspace: Workspace, getSettings: () => ArrowsPluginSettings) {
		this.workspace = workspace;
		this.getSettings = getSettings;
		this.instances = new Map();
	}

	postProcess(el: HTMLElement, _ctx: MarkdownPostProcessorContext) {
		const hasTokens = this.tokenizeElement(el);
		if (!hasTokens) return;

		this.wrapBoxesInElement(el);

		const previewView = el.closest(".markdown-preview-view");
		if (previewView instanceof HTMLElement) {
			this.ensureInstance(previewView).scheduleRender();
		} else {
			requestAnimationFrame(() => {
				if (!el.isConnected) return;
				const attachedPreview = el.closest(".markdown-preview-view");
				if (attachedPreview instanceof HTMLElement) {
					this.ensureInstance(attachedPreview).scheduleRender();
				}
			});
		}
	}

	refreshAll() {
		this.pruneDisconnected();

		this.workspace.iterateAllLeaves((leaf) => {
			if (!(leaf.view instanceof MarkdownView)) return;
			const previewView = leaf.view.containerEl.querySelector(".markdown-preview-view");
			if (!(previewView instanceof HTMLElement)) return;
			const hasAny = previewView.querySelector(
				`.${constants.RV_TOKEN_CLASS}, .${constants.RV_BOX_CLASS}`
			);
			if (hasAny) {
				this.ensureInstance(previewView).scheduleRender();
			}
		});

		this.instances.forEach((instance) => {
			instance.scheduleRender();
		});
	}

	destroyAll() {
		this.instances.forEach((instance) => instance.destroy());
		this.instances.clear();
	}

	private ensureInstance(previewView: HTMLElement): ReadingViewInstance {
		this.pruneDisconnected();
		const existing = this.instances.get(previewView);
		if (existing && existing.isConnected()) {
			return existing;
		}
		if (existing) {
			existing.destroy();
			this.instances.delete(previewView);
		}
		const created = new ReadingViewInstance(previewView, this.getSettings);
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

	private tokenizeElement(root: HTMLElement): boolean {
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
			ARROW_SOURCE_REGEX.lastIndex = 0;
			let match: RegExpExecArray | null;
			let lastIndex = 0;
			const fragment = document.createDocumentFragment();
			let matchedThisNode = false;

			while ((match = ARROW_SOURCE_REGEX.exec(text)) !== null) {
				const raw = match[0];
				const source = match[1];
				if (!source.trim()) continue;

				matchedThisNode = true;
				foundAny = true;

				if (match.index > lastIndex) {
					fragment.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
				}

				const span = document.createElement("span");
				span.className = constants.RV_TOKEN_CLASS;
				span.dataset.maSource = source;
				span.dataset.maRaw = raw;
				span.textContent = raw;
				fragment.appendChild(span);

				lastIndex = match.index + raw.length;
			}

			if (matchedThisNode) {
				if (lastIndex < text.length) {
					fragment.appendChild(document.createTextNode(text.slice(lastIndex)));
				}
				textNode.parentNode?.replaceChild(fragment, textNode);
			}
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

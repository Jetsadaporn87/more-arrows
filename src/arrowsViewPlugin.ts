import { EditorState, StateEffect, Text } from "@codemirror/state";
import { EditorView, ViewUpdate, Decoration, DecorationSet, ViewPlugin, WidgetType } from "@codemirror/view";
import { ArrowsManager } from "./arrowsManager";
import { ArrowIdentifierData, ArrowIdentifierPosData, ArrowIdentifierCollection, arrowIdentifierCollectionIsResolved, rangeWithinExcludedContext, colorToEffectiveColor } from './utils';
import * as constants from "./consts";
import {
    DocumentAnalysisSnapshot,
    DocumentArrowToken,
    MarkdownBlockInfo,
    ResolvedConnectionGroup,
    analyzeDocumentSnapshot,
    pairBoxTokensWithinBlocks
} from "./arrowDocumentOps";
import { getArrowConfigFromView } from "./arrowsConfig";

import { editorLivePreviewField } from "obsidian";
import { readAnnotations } from "./standaloneAnnotations";

const noteAnnotations = new WeakMap<Text, ReturnType<typeof readAnnotations>>();

export const refreshAllArrows = StateEffect.define();

export interface CachedLivePreviewScan {
    tokens: DocumentArrowToken[];
    blockInfo: MarkdownBlockInfo;
    snapshot: DocumentAnalysisSnapshot;
    scanMs: number;
}

const GLOBAL_SCAN_CACHE_KEY = "__maLivePreviewScanCache";
const livePreviewScanCache: WeakMap<Text, CachedLivePreviewScan> =
    ((globalThis as unknown as Record<string, WeakMap<Text, CachedLivePreviewScan>>)[GLOBAL_SCAN_CACHE_KEY]) ??
    ((globalThis as unknown as Record<string, WeakMap<Text, CachedLivePreviewScan>>)[GLOBAL_SCAN_CACHE_KEY] = new WeakMap<Text, CachedLivePreviewScan>());

export function getCachedLivePreviewScan(state: EditorState): CachedLivePreviewScan | null {
    return livePreviewScanCache.get(state.doc) ?? null;
}

export function getOrComputeLivePreviewScan(state: EditorState): CachedLivePreviewScan {
    let cached = livePreviewScanCache.get(state.doc);
    if (!cached) {
        const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
        const snapshot = analyzeDocumentSnapshot(state.doc.toString());
        const endedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
        cached = {
            tokens: snapshot.tokens,
            blockInfo: snapshot.blockInfo,
            snapshot,
            scanMs: Math.max(0, endedAt - startedAt)
        };
        livePreviewScanCache.set(state.doc, cached);
    }
    return cached;
}

export function scanLivePreviewArrowPosData(state: EditorState): ArrowIdentifierPosData[] {
    const cached = getOrComputeLivePreviewScan(state);

    const arrowIdentifierPosData: ArrowIdentifierPosData[] = [];

    for (const token of cached.tokens) {
        if (rangeWithinExcludedContext(token.from, token.to, state)) {
            continue;
        }
        arrowIdentifierPosData.push({
            from: token.from,
            to: token.to,
            arrowData: token.data
        });
    }

    return arrowIdentifierPosData;
}

export interface PairedBoxDecoration {
    open: ArrowIdentifierPosData;
    close: ArrowIdentifierPosData;
    isStart: boolean;
}

/**
 * Pairs box opening tags (`start` and box `ends`) with their `{/id}` closing tags
 * in document order so backward and adjacent box arrows never produce inverted spans.
 */
export function pairBoxDecorationsInDocumentOrder(
    collection: ArrowIdentifierCollection,
    docText?: string,
    blockInfo?: MarkdownBlockInfo
): PairedBoxDecoration[] {
    if (collection.boxClosings.length === 0) return [];

    if (docText !== undefined) {
        const posByDocToken = new Map<DocumentArrowToken, { posData: ArrowIdentifierPosData; isStart: boolean }>();
        const tokens: DocumentArrowToken[] = [];
        const makeDocToken = (posData: ArrowIdentifierPosData, isStart: boolean) => {
            const tok: DocumentArrowToken = {
                from: posData.from,
                to: posData.to,
                raw: docText.slice(posData.from, posData.to),
                data: posData.arrowData
            };
            posByDocToken.set(tok, { posData, isStart });
            tokens.push(tok);
        };

        if (collection.start && collection.start.arrowData.isBox) {
            makeDocToken(collection.start, true);
        }
        for (const end of collection.ends) {
            if (end.arrowData.isBox) {
                makeDocToken(end, false);
            }
        }
        for (const close of collection.boxClosings) {
            makeDocToken(close, false);
        }

        tokens.sort((a, b) => a.from - b.from);
        const pairing = pairBoxTokensWithinBlocks(tokens, docText, blockInfo);
        const pairs: PairedBoxDecoration[] = [];
        for (const [openTok, closeTok] of pairing.pairs.entries()) {
            const openEntry = posByDocToken.get(openTok);
            const closeEntry = posByDocToken.get(closeTok);
            if (!openEntry || !closeEntry) continue;
            pairs.push({
                open: openEntry.posData,
                close: closeEntry.posData,
                isStart: openEntry.isStart
            });
        }
        pairs.sort((a, b) => a.open.from - b.open.from);
        return pairs;
    }

    const events: Array<{
        kind: "open" | "close";
        token: ArrowIdentifierPosData;
        isStart: boolean;
    }> = [];

    if (collection.start && collection.start.arrowData.isBox) {
        events.push({ kind: "open", token: collection.start, isStart: true });
    }
    for (const end of collection.ends) {
        if (end.arrowData.isBox) {
            events.push({ kind: "open", token: end, isStart: false });
        }
    }
    for (const close of collection.boxClosings) {
        events.push({ kind: "close", token: close, isStart: false });
    }

    events.sort((a, b) => {
        if (a.token.from !== b.token.from) {
            return a.token.from - b.token.from;
        }
        if (a.kind === b.kind) return 0;
        return a.kind === "close" ? -1 : 1;
    });

    const stack: Array<{ token: ArrowIdentifierPosData; isStart: boolean }> = [];
    const pairs: PairedBoxDecoration[] = [];

    for (const ev of events) {
        if (ev.kind === "open") {
            stack.push({ token: ev.token, isStart: ev.isStart });
        } else {
            const top = stack.pop();
            if (top && top.token.to <= ev.token.from) {
                pairs.push({
                    open: top.token,
                    close: ev.token,
                    isStart: top.isStart
                });
            }
        }
    }

    pairs.sort((a, b) => a.open.from - b.open.from);
    return pairs;
}

export function collectArrowIdentifierPosData(arrowIdentifierPosData: ArrowIdentifierPosData[]): ArrowIdentifierCollection[] {
    const result: {[identifier: string]: ArrowIdentifierCollection} = {};

    for (const arrowIdentifierPos of arrowIdentifierPosData) {
        const arrowData = arrowIdentifierPos.arrowData;
        const identifier = arrowData.identifier;
        const isStart = arrowData.isStart;
        const isBoxClosing = arrowData.isBoxClosing;

        // Group by identifier
        if (!(identifier in result)) {
            result[identifier] = {identifier: identifier, ends: [], boxClosings: []};
        }

        if (isBoxClosing) {
            // This is a box closing tag like {/arrow-id}
            result[identifier].boxClosings.push(arrowIdentifierPos);
        }
        else if (isStart) {
            // First start tag in document order is canonical; subsequent starts with the same ID are treated as ends
            if (!result[identifier].start) {
                result[identifier].start = arrowIdentifierPos;
            } else {
                result[identifier].ends.push(arrowIdentifierPos);
            }
        }
        else {
            result[identifier].ends.push(arrowIdentifierPos);
        }
    }

    return Object.values(result);
}

export class ArrowsViewPlugin {
    svgHost: HTMLElement;
    svg: SVGSVGElement;
    arrowsManager: ArrowsManager;
    arrowIdentifierCollections: ArrowIdentifierCollection[];
    decorations: DecorationSet;
    private resizeObserver: ResizeObserver | null = null;
    private rafId: number | null = null;

    constructor(view: EditorView) {
        // Create an SVG overlay scoped to the editor scroll container
        this.createSvgOverlay(view);
        this.arrowsManager = new ArrowsManager(view, this.svg, this.svgHost);
        this.setupResizeObserver(view);
        this.initialiseArrows(view);
    }

    createSvgOverlay(view: EditorView) {
        const sizer = view.scrollDOM.querySelector(".cm-sizer");
        this.svgHost = sizer instanceof HTMLElement ? sizer : view.scrollDOM;

        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.classList.add(constants.ARROW_SVG_CLASS);
        svg.setAttribute("aria-hidden", "true");
        this.svgHost.appendChild(svg);
        this.svg = svg;
    }

    setupResizeObserver(view: EditorView) {
        if (typeof ResizeObserver === "undefined") {
            this.resizeObserver = null;
            return;
        }
        this.resizeObserver = new ResizeObserver(() => {
            this.scheduleDraw();
        });
        this.resizeObserver.observe(this.svgHost);
        if (this.svgHost !== view.scrollDOM) {
            this.resizeObserver.observe(view.scrollDOM);
        }
    }

    scheduleDraw() {
        if (this.rafId !== null) {
            cancelAnimationFrame(this.rafId);
        }
        this.rafId = requestAnimationFrame(() => {
            this.rafId = null;
            if (!this.svg.isConnected || !this.arrowIdentifierCollections) return;
            this.arrowsManager.drawArrows(this.arrowIdentifierCollections);
        });
    }

    initialiseArrows(view: EditorView) {
        this.decorations = Decoration.none;

        // Wait until syntaxTree is ready and widgets have been rendered in the DOM to draw arrows
        queueMicrotask(() => {
            if (!this.svg.isConnected) return;
            const posData = scanLivePreviewArrowPosData(view.state);
            this.arrowIdentifierCollections = this.collectArrowIdentifierPosData(posData);
            const decos = this.arrowIdentifierCollectionsToDecos(this.arrowIdentifierCollections, view);
            this.decorations = decos;

            this.scheduleDraw();
        });
    }

    update(update: ViewUpdate) {
        let shouldRefreshAllArrows = false;
        for (const transaction of update.transactions) {
            for (const effect of transaction.effects) {
                if (effect.is(refreshAllArrows)) {
                    shouldRefreshAllArrows = true;
                    break;
                }
            }
        }
        if (shouldRefreshAllArrows) {
            this.arrowsManager.removeAllArrows();
            this.initialiseArrows(update.view);
            return;
        }

        if (update.docChanged) {
            // Rescan document tokens via centralized scanner when document text changes
            const posData = scanLivePreviewArrowPosData(update.state);
            this.arrowIdentifierCollections = this.collectArrowIdentifierPosData(posData);
            const decos = this.arrowIdentifierCollectionsToDecos(this.arrowIdentifierCollections, update.view);
            this.decorations = decos;
        } else if (update.selectionSet) {
            // Rebuild decorations for cursor reveal/hide without re-scanning unchanged text
            if (!this.arrowIdentifierCollections) {
                const posData = scanLivePreviewArrowPosData(update.state);
                this.arrowIdentifierCollections = this.collectArrowIdentifierPosData(posData);
            }
            const decos = this.arrowIdentifierCollectionsToDecos(this.arrowIdentifierCollections, update.view);
            this.decorations = decos;
        }

        if (update.docChanged || update.selectionSet || update.viewportChanged || update.geometryChanged || update.heightChanged) {
            // Wait until DOM updates have been committed to redraw arrows
            this.scheduleDraw();
        }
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
        this.arrowsManager.destroy();
        this.svg.remove();
    }

    collectArrowIdentifierPosData(arrowIdentifierPosData: ArrowIdentifierPosData[]): ArrowIdentifierCollection[] {
        return collectArrowIdentifierPosData(arrowIdentifierPosData);
    }

    arrowIdentifierCollectionsToDecos(arrowIdentifierCollections: ArrowIdentifierCollection[], view: EditorView): DecorationSet {
        const decos = [];
        const docText = view.state.doc.toString();
        const cachedScan = getCachedLivePreviewScan(view.state);
        if (cachedScan && view.state.field?.(editorLivePreviewField, false)) {
            let spans = noteAnnotations.get(view.state.doc);
            if (!spans) {
                spans = readAnnotations(docText, cachedScan.snapshot);
                noteAnnotations.set(view.state.doc, spans);
            }
            for (const item of spans) {
                const sel = view.state.selection.main;
                const editingTag = (sel.from > item.from && sel.from < item.start) ||
                    (sel.to > item.end && sel.to < item.to);
                if (editingTag || (item.label && sel.to >= item.to && sel.to < item.label.to)) continue;
                decos.push(Decoration.replace({ inclusive: false }).range(item.from, item.start));
                decos.push(Decoration.mark({ class: "ma-note-" + item.kind + (item.align === "left" ? "" : " ma-align-" + item.align), attributes: { "data-ma-note-group": String(item.from) } }).range(item.start, item.end));
                const widget = item.kind === "brace" ? new BraceControl(item.from,item.label?.value ?? "",view.state.doc) : undefined;
                decos.push(Decoration.replace({ inclusive: false }).range(item.end, item.to));
                if (widget) {
                    if (item.label) decos.push(Decoration.replace({inclusive:false}).range(item.to,item.label.to));
                    decos.push(Decoration.widget({widget,side:1}).range(item.label?.to ?? item.to));
                }
            }
        }
        const blockInfo = cachedScan?.blockInfo;
        let snapshotGroupById: Map<string, ResolvedConnectionGroup> | null = null;
        if (cachedScan?.snapshot?.diagnosticsReport) {
            snapshotGroupById = new Map();
            for (const g of cachedScan.snapshot.diagnosticsReport.groups) {
                snapshotGroupById.set(g.arrowId, g);
            }
        }

        for (const arrowIdentifierCollection of arrowIdentifierCollections) {
            const isResolved = arrowIdentifierCollectionIsResolved(arrowIdentifierCollection);
            // Include all boxClosings in allArrowIdentifiers so they get decorations (to hide them)
            const allArrowIdentifiers = [
                arrowIdentifierCollection.start, 
                ...arrowIdentifierCollection.ends,
                ...arrowIdentifierCollection.boxClosings
            ];
            let color = "";
            let boxColor = "";

            if (isResolved) {
                const start = arrowIdentifierCollection.start;
                if (!start) continue;

                const startColor = start.arrowData.color;
                if (startColor) color = startColor;
                
                const startBoxColor = start.arrowData.boxColor;
                if (startBoxColor) boxColor = startBoxColor;
                
                // Handle box decorations - reuse precomputed snapshot pairing inside WorkBudget when available
                if (arrowIdentifierCollection.boxClosings.length > 0) {
                    const snapGroup = snapshotGroupById?.get(arrowIdentifierCollection.identifier);
                    let pairedBoxes: PairedBoxDecoration[];
                    if (snapGroup) {
                        const posByFrom = new Map<number, ArrowIdentifierPosData>();
                        if (arrowIdentifierCollection.start) {
                            posByFrom.set(arrowIdentifierCollection.start.from, arrowIdentifierCollection.start);
                        }
                        for (const end of arrowIdentifierCollection.ends) {
                            posByFrom.set(end.from, end);
                        }
                        for (const close of arrowIdentifierCollection.boxClosings) {
                            posByFrom.set(close.from, close);
                        }
                        pairedBoxes = [];
                        if (snapGroup.start && snapGroup.startClose) {
                            const openPos = posByFrom.get(snapGroup.start.from);
                            const closePos = posByFrom.get(snapGroup.startClose.from);
                            if (openPos && closePos && openPos.arrowData.isBox) {
                                pairedBoxes.push({ open: openPos, close: closePos, isStart: true });
                            }
                        }
                        for (const branch of snapGroup.ends) {
                            if (!branch.close) continue;
                            const openPos = posByFrom.get(branch.open.from);
                            const closePos = posByFrom.get(branch.close.from);
                            if (openPos && closePos && openPos.arrowData.isBox) {
                                pairedBoxes.push({ open: openPos, close: closePos, isStart: false });
                            }
                        }
                        if (pairedBoxes.length > 1) {
                            pairedBoxes.sort((a, b) => a.open.from - b.open.from);
                        }
                    } else if (snapshotGroupById !== null) {
                        // Authoritative cached snapshot had no valid group (e.g. suppressed/incomplete) -> never fall back to unbudgeted re-pairing
                        pairedBoxes = [];
                    } else {
                        pairedBoxes = pairBoxDecorationsInDocumentOrder(
                            arrowIdentifierCollection,
                            docText,
                            blockInfo
                        );
                    }
                    for (const pair of pairedBoxes) {
                        const effectiveBoxColor = pair.isStart
                            ? (boxColor
                                ? colorToEffectiveColor(boxColor, getArrowConfigFromView(view))
                                : colorToEffectiveColor(color, getArrowConfigFromView(view)))
                            : (pair.open.arrowData.boxColor
                                ? colorToEffectiveColor(pair.open.arrowData.boxColor, getArrowConfigFromView(view))
                                : (boxColor
                                    ? colorToEffectiveColor(boxColor, getArrowConfigFromView(view))
                                    : (color ? colorToEffectiveColor(color, getArrowConfigFromView(view)) : "var(--text-normal)")));

                        const boxDeco = Decoration.mark({
                            tagName: "span",
                            class: constants.ARROW_BOX_CLASS,
                            attributes: {
                                style: `--ma-box-color: ${effectiveBoxColor};`,
                                "data-arrow-box-for": String(pair.open.from),
                                "data-arrow-id": arrowIdentifierCollection.identifier
                            }
                        }).range(pair.open.to, pair.close.from);

                        decos.push(boxDeco);
                    }
                }
            }

            color = colorToEffectiveColor(color, getArrowConfigFromView(view));

            for (const [index, arrowIdentifier] of allArrowIdentifiers.entries()) {
                if (!arrowIdentifier) continue;
                
                // "Unravel" the prettified circle when the cursor lies on the arrow identifier
                const sel = view.state.selection.main;
                const shouldUnravel = (sel.from >= arrowIdentifier.from) && (sel.to <= arrowIdentifier.to);
                
                // Skip box closing tags - they should not have circle decorations
                if (arrowIdentifier.arrowData.isBoxClosing) {
                    // Show the box closing tag when cursor is on it, hide it otherwise
                    if (shouldUnravel) {
                        const deco = Decoration.mark({
                            tagName: "span",
                            class: constants.ARROW_IDENTIFIER_CLASS,
                            attributes: {
                                "data-arrow-id": arrowIdentifier.arrowData.identifier
                            },
                            arrowIdentifierPosData: arrowIdentifier
                        }).range(arrowIdentifier.from, arrowIdentifier.to);
                        decos.push(deco);
                    } else {
                        // Hide the box closing tag completely when not editing
                        const deco = Decoration.replace({
                            widget: new EmptyWidget(),
                            inclusive: false,
                            block: false
                        }).range(arrowIdentifier.from, arrowIdentifier.to);
                        decos.push(deco);
                    }
                    continue;
                }

                let deco;
                const role: "start" | "end" =
                    arrowIdentifier === arrowIdentifierCollection.start ? "start" : "end";
                const endBranchOrdinal =
                    role === "end" ? arrowIdentifierCollection.ends.indexOf(arrowIdentifier) : -1;
                const branchAttr = role === "start" ? "start" : String(Math.max(0, endBranchOrdinal));

                if (isResolved && !shouldUnravel) {
                    const nextArrowIdentifier = allArrowIdentifiers[(index+1) % allArrowIdentifiers.length];
                    const scrollTo = nextArrowIdentifier?.from;

                    // If this identifier has isBox, use an invisible circle that can still be a target for arrows
                    if (arrowIdentifier.arrowData.isBox) {
                        deco = Decoration.replace({
                            widget: new InvisibleCircle(arrowIdentifier.arrowData, arrowIdentifier.from, role, branchAttr),
                            inclusive: false,
                            block: false,
                            arrowIdentifierPosData: arrowIdentifier,
                            scrollTo: scrollTo
                        }).range(arrowIdentifier.from, arrowIdentifier.to);
                    }
                    else {
                        deco = Decoration.replace({
                            widget: new PrettifiedCircle(color, arrowIdentifier.arrowData, arrowIdentifier.from, role, branchAttr),
                            inclusive: false,
                            block: false,
                            arrowIdentifierPosData: arrowIdentifier,
                            scrollTo: scrollTo,
                            arrowRole: role,
                            branchOrdinal: role === "end" ? Math.max(0, endBranchOrdinal) : null
                        }).range(arrowIdentifier.from, arrowIdentifier.to);
                    }
                }
                else {
                    deco = Decoration.mark({
                        tagName: "span",
                        class: constants.ARROW_IDENTIFIER_CLASS,
                        attributes: {
                            "data-arrow-pos": String(arrowIdentifier.from),
                            "data-arrow-id": arrowIdentifier.arrowData.identifier,
                            "data-arrow-role": role,
                            "data-arrow-branch": branchAttr
                        },
                        arrowIdentifierPosData: arrowIdentifier
                    }).range(arrowIdentifier.from, arrowIdentifier.to);
                }

                decos.push(deco);
            }
        }

        return Decoration.set(decos, true);
    }
}


export const arrowsViewPlugin = ViewPlugin.fromClass(
    ArrowsViewPlugin,
    {
        decorations: v => v.decorations,
        eventHandlers: {
            // D01: Single click/tap on ● selects the connection; Alt+Click on desktop navigates immediately.
            mousedown: function (this, event, view) {
                const target = event.target;
                if (!(target instanceof HTMLElement)) return;
                if (!target.hasClass(constants.ARROW_IDENTIFIER_PRETTIFIED_CIRCLE_CLASS)) return;

                const decos: DecorationSet = this.decorations;
                const rangeCursor = decos.iter();
                const pos = view.posAtDOM(target);

                while (rangeCursor.value != null) {
                    if (rangeCursor.from === pos) break;
                    rangeCursor.next();
                }

                const deco = rangeCursor.value;
                if (deco == null) return;

                if (event.altKey) {
                    const scrollTo = deco.spec.scrollTo;
                    if (typeof scrollTo === "number") {
                        view.dispatch({
                            effects: EditorView.scrollIntoView(scrollTo, { y: "center" })
                        });
                    }
                    event.preventDefault();
                    return;
                }

                // D-M2 (B): Plain dot clicks/taps only select in Connection Browse mode;
                // never hijack editing or cursor placement in Normal Mode.
                if (!view.dom.closest(".more-arrows-connection-mode")) {
                    return;
                }

                const arrowId = target.getAttribute("data-arrow-id");
                const roleAttr = target.getAttribute("data-arrow-role");
                const branchAttr = target.getAttribute("data-arrow-branch");
                const parsedBranch =
                    roleAttr === "end" && branchAttr !== null && branchAttr !== "start"
                        ? Number(branchAttr)
                        : null;

                if (arrowId) {
                    view.dom.dispatchEvent(
                        new CustomEvent("more-arrows-dot-select", {
                            bubbles: true,
                            detail: {
                                arrowId,
                                role: roleAttr === "start" ? "start" : "end",
                                branchOrdinal: Number.isFinite(parsedBranch) ? parsedBranch : null,
                                clientX: event.clientX,
                                clientY: event.clientY,
                                pos
                            }
                        })
                    );
                    event.preventDefault();
                    event.stopPropagation();
                }
            }
        }
    }
);


class BraceControl extends WidgetType {
    constructor(readonly at: number, readonly label: string, readonly doc: Text) { super(); }
    eq(other: BraceControl) {
        return this.at === other.at && this.label === other.label && this.doc === other.doc;
    }
    toDOM(view: EditorView) {
        const el = view.dom.ownerDocument.createElement("span");
        el.className = "ma-brace-control" + (this.label ? " ma-brace-label" : " ma-brace-add");
        el.dataset.maFor = String(this.at);
        el.setAttribute("role","button");
        el.setAttribute("aria-label",this.label ? "Edit label " + this.label : "Add brace label");
        el.tabIndex = 0;
        el.textContent = this.label || "⊕";
        const open = (e: Event) => {
            e.preventDefault();
            e.stopPropagation();
            if (view.state.doc !== this.doc || !el.isConnected) return;
            view.dom.dispatchEvent(new CustomEvent("ma-brace-edit", {
                bubbles:true, detail:{view, at:this.at}
            }));
        };
        el.onmousedown = e => e.preventDefault();
        el.onclick = open;
        el.onkeydown = e => { if (e.key === "Enter" || e.key === " ") open(e); };
        return el;
    }
}

class PrettifiedCircle extends WidgetType {
    private readonly color: string;
    private readonly arrowIdentifierData: ArrowIdentifierData;
    private readonly pos: number;
    private readonly role: "start" | "end";
    private readonly branchAttr: string;

    constructor(
        color: string,
        arrowIdentifierData: ArrowIdentifierData,
        pos: number,
        role: "start" | "end" = "end",
        branchAttr: string = "0"
    ) {
        super();

        this.color = color;
        this.arrowIdentifierData = arrowIdentifierData;
        this.pos = pos;
        this.role = role;
        this.branchAttr = branchAttr;
    }

    eq(other: PrettifiedCircle) {
        return (
            other.color === this.color &&
            other.pos === this.pos &&
            other.role === this.role &&
            other.branchAttr === this.branchAttr &&
            other.arrowIdentifierData.identifier === this.arrowIdentifierData.identifier
        );
    }

    toDOM() {
        const span = document.createElement("span");
        span.style.color = this.color;
        span.className = constants.ARROW_IDENTIFIER_PRETTIFIED_CIRCLE_CLASS;
        span.setAttribute("data-arrow-pos", String(this.pos));
        span.setAttribute("data-arrow-id", this.arrowIdentifierData.identifier);
        span.setAttribute("data-arrow-role", this.role);
        span.setAttribute("data-arrow-branch", this.branchAttr);

        span.textContent = "●" // •
        return span;
    }

    ignoreEvent() {
        return false;
    }
}

class EmptyWidget extends WidgetType {
    constructor() {
        super();
    }

    eq(other: EmptyWidget) {
        return true;
    }

    toDOM() {
        const span = document.createElement("span");
        span.style.display = "none";
        return span;
    }

    ignoreEvent() {
        return false;
    }
}

class InvisibleCircle extends WidgetType {
    private readonly arrowIdentifierData: ArrowIdentifierData;
    private readonly pos: number;
    private readonly role: "start" | "end";
    private readonly branchAttr: string;

    constructor(
        arrowIdentifierData: ArrowIdentifierData,
        pos: number,
        role: "start" | "end" = "end",
        branchAttr: string = "0"
    ) {
        super();
        this.arrowIdentifierData = arrowIdentifierData;
        this.pos = pos;
        this.role = role;
        this.branchAttr = branchAttr;
    }

    eq(other: InvisibleCircle) {
        return (
            other.pos === this.pos &&
            other.role === this.role &&
            other.branchAttr === this.branchAttr &&
            other.arrowIdentifierData.identifier === this.arrowIdentifierData.identifier
        );
    }

    toDOM() {
        const span = document.createElement("span");
        span.className = constants.ARROW_IDENTIFIER_PRETTIFIED_CIRCLE_CLASS;
        span.setAttribute("data-arrow-pos", String(this.pos));
        span.setAttribute("data-arrow-id", this.arrowIdentifierData.identifier);
        span.setAttribute("data-arrow-role", this.role);
        span.setAttribute("data-arrow-branch", this.branchAttr);
        span.style.opacity = "0";
        span.style.width = "0";
        span.style.height = "0";
        span.style.display = "inline-block";
        span.textContent = "";
        return span;
    }

    ignoreEvent() {
        return false;
    }
}

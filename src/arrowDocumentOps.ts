import { ARROW, BOX, MARGIN, NOARROW } from "./consts";
import type { LabelOrientation } from "./settings";
import {
	ArrowIdentifierData,
	ArrowLineStyle,
	ArrowStartTagInput,
	arrowSourceToArrowIdentifierData,
	serializeArrowBoxClosingTag,
	serializeArrowEndTag,
	serializeArrowStartTag
} from "./utils";

export interface DocumentArrowToken {
	from: number;
	to: number;
	raw: string;
	data: ArrowIdentifierData;
}

export interface TextChangeSpec {
	from: number;
	to: number;
	insert: string;
}

export interface ExcludedMarkdownRange {
	from: number;
	to: number;
}

export const ANALYSIS_WORK_BUDGET_B = 67_109_888;
export const ANALYSIS_WORK_K = 64;
export const ANALYSIS_WORK_C = 1_024;
export const INCOMPLETE_TERMINATION_RESERVE = 64;

export function computeAnalysisWorkLimit(docLength: number): number {
	return Math.min(
		ANALYSIS_WORK_BUDGET_B,
		ANALYSIS_WORK_K * Math.max(0, docLength) + ANALYSIS_WORK_C
	);
}

export interface AmbiguousRange {
	from: number;
	to: number;
	reason: "delimiter-conflict" | "analysis-incomplete";
	quickFixDollarOffset?: number;
}

export interface SuppressionRange {
	from: number;
	to: number;
	reason:
		| "delimiter-conflict"
		| "conservative-wins"
		| "unsupported-html"
		| "analysis-incomplete";
}

export type AnalysisStage =
	| "inventory"
	| "crNormalization"
	| "grammar"
	| "extraction"
	| "unsafeDependency"
	| "relationshipDiagnostics"
	| "termination";

export interface AnalysisStageWorkMetrics {
	inventory: number;
	crNormalization: number;
	grammar: number;
	extraction: number;
	unsafeDependency: number;
	relationshipDiagnostics: number;
	termination: number;
}

export interface AnalysisWorkMetrics {
	limit: number;
	total: number;
	sourceText: number;
	grammarState: number;
	idInventory: number;
	rangesTokens: number;
	snapshotTermination: number;
	budgetExhausted: boolean;
	exhaustedStage?: AnalysisStage | null;
	stages?: AnalysisStageWorkMetrics;
}

export interface AnalysisOptions {
	workBudgetOverride?: number;
	stageWorkCaps?: Partial<Record<AnalysisStage, number>>;
}

export interface MarkdownBlockInfo {
	lineStarts: number[];
	blockIdByLine: number[];
	excludedRanges: ExcludedMarkdownRange[];
	masked: string;
}

export interface DocumentAnalysisSnapshot {
	docLength: number;
	blockInfo: MarkdownBlockInfo;
	excludedRanges: ExcludedMarkdownRange[];
	ambiguousRanges: AmbiguousRange[];
	suppressionRanges: SuppressionRange[];
	tokens: DocumentArrowToken[];
	rawEligibleTokens: DocumentArrowToken[];
	uncertainArrowIds: ReadonlySet<string>;
	lexicalIdInventory: ReadonlySet<string>;
	inventoryComplete: boolean;
	analysisIncomplete: boolean;
	incompleteFrom: number | null;
	boxPairing: BoxPairingResult;
	diagnosticsReport: StructuralDiagnosticsReport;
	work: AnalysisWorkMetrics;
}

export interface AmbiguousDollarQuickFixTarget {
	offset: number;
	ambiguousFrom: number;
	ambiguousTo: number;
	line: number;
	snippet: string;
}

export interface BuildQuickFixResult {
	ok: boolean;
	reason?: string;
	message?: string;
	targetOffset?: number;
	changes?: TextChangeSpec[];
}

export interface TokenAnchorSnapshot {
	from: number;
	to: number;
	raw: string;
}

export interface SnapshotBranchRef {
	documentId: string;
	docRevision: number;
	arrowId: string;
	branchOrdinal: number;
	groupEndCount: number;
	startOpen: TokenAnchorSnapshot;
	startClose: TokenAnchorSnapshot | null;
	endOpen: TokenAnchorSnapshot;
	endClose: TokenAnchorSnapshot | null;
}

export type DiagnosticCode =
	| "unpaired-start"
	| "orphan-end"
	| "duplicate-start"
	| "unclosed-box"
	| "stray-box-closing"
	| "empty-box";

export interface StructuralDiagnostic {
	id: string;
	code: DiagnosticCode;
	arrowId: string;
	severity: "error" | "warning";
	line: number;
	from: number;
	to: number;
	tokens: TokenAnchorSnapshot[];
	message: string;
	emptyInnerRange?: { from: number; to: number };
	relatedEndCount?: number;
	ambiguous?: boolean;
}

export interface ResolvedBranchEntry {
	open: DocumentArrowToken;
	close: DocumentArrowToken | null;
	branchOrdinal: number;
}

export interface ResolvedConnectionGroup {
	arrowId: string;
	start: DocumentArrowToken | null;
	startClose: DocumentArrowToken | null;
	ends: ResolvedBranchEntry[];
	duplicateStarts: DocumentArrowToken[];
	hasErrors: boolean;
}

export interface StructuralDiagnosticsReport {
	groups: ResolvedConnectionGroup[];
	diagnostics: StructuralDiagnostic[];
	tokenCount: number;
	work?: AnalysisWorkMetrics;
}

export interface BoxPairingResult {
	pairs: Map<DocumentArrowToken, DocumentArrowToken>;
	closeToOpen: Map<DocumentArrowToken, DocumentArrowToken>;
	unclosedOpens: DocumentArrowToken[];
	strayClosings: DocumentArrowToken[];
	emptyBoxPairs: Array<{ open: DocumentArrowToken; close: DocumentArrowToken }>;
	ambiguousTokens: Set<DocumentArrowToken>;
}

export type ReconnectValidationReason =
	| ConnectValidationReason
	| "empty-destination"
	| "unchanged-destination"
	| "invalid-anchor-snapshot"
	| "post-validation-failed";

export interface ValidateReconnectRangeResult {
	ok: boolean;
	from?: number;
	to?: number;
	reason?: ReconnectValidationReason;
	message?: string;
}

export interface BuildReconnectArrowParams {
	arrowId: string;
	role: "source" | "target";
	relocatedOpen: TokenAnchorSnapshot;
	relocatedClose: TokenAnchorSnapshot | null;
	newFrom: number;
	newTo: number;
	excludedRanges?: ExcludedMarkdownRange[];
	extraExcluded?: boolean;
	precomputedSnapshot?: DocumentAnalysisSnapshot;
}

export interface BuildReconnectArrowResult {
	ok: boolean;
	changes?: TextChangeSpec[];
	relocatedExpectedOffset?: number;
	reason?: ReconnectValidationReason;
	message?: string;
}

export interface BuildDeleteBranchResult {
	ok: boolean;
	scope?: "branch" | "group";
	changes?: TextChangeSpec[];
	reason?: string;
	message?: string;
}

export type GuidedRepairAction =
	| {
			kind: "remove-stray-closing";
			arrowId: string;
			token: TokenAnchorSnapshot;
	  }
	| {
			kind: "remove-orphan-end";
			arrowId: string;
			token: TokenAnchorSnapshot;
	  }
	| {
			kind: "remove-all-orphans";
			arrowId: string;
	  }
	| {
			kind: "delete-unpaired-start";
			arrowId: string;
			token: TokenAnchorSnapshot;
	  }
	| {
			kind: "convert-duplicate-start-to-end";
			arrowId: string;
			token: TokenAnchorSnapshot;
	  }
	| {
			kind: "split-duplicate-start-to-new-id";
			arrowId: string;
			token: TokenAnchorSnapshot;
	  }
	| {
			kind: "remove-unclosed-box-open";
			arrowId: string;
			token: TokenAnchorSnapshot;
	  }
	| {
			kind: "attach-missing-target";
			arrowId: string;
			targetFrom: number;
			targetTo: number;
			extraExcluded?: boolean;
	  }
	| {
			kind: "attach-missing-source";
			arrowId: string;
			targetFrom: number;
			targetTo: number;
			style: ConnectArrowStyleOptions;
			extraExcluded?: boolean;
	  }
	| {
			kind: "reselect-unclosed-box";
			arrowId: string;
			token: TokenAnchorSnapshot;
			targetFrom: number;
			targetTo: number;
			extraExcluded?: boolean;
	  };

export interface BuildGuidedRepairResult {
	ok: boolean;
	changes?: TextChangeSpec[];
	scopePreview?: string;
	requiresConfirmation?: boolean;
	allocatedNewId?: string;
	reason?: string;
	message?: string;
}

export interface ConnectTextRange {
	from: number;
	to: number;
}

export type ConnectValidationReason =
	| "invalid-range"
	| "empty-selection"
	| "multiline-box"
	| "contains-reserved-braces"
	| "excluded-context"
	| "overlaps-existing-token"
	| "source-target-overlap"
	| "invalid-id"
	| "duplicate-id";

export interface ConnectValidationResult {
	ok: boolean;
	reason?: ConnectValidationReason;
	message?: string;
}

export interface ConnectArrowStyleOptions {
	arrowType: string;
	color: string;
	boxColor?: string;
	lineStyle?: ArrowLineStyle;
	arrowhead?: "default" | "double";
	labelOrientation?: LabelOrientation;
	defaultLabelOrientation?: LabelOrientation;
}

export interface ConnectArrowParams {
	source: ConnectTextRange;
	target: ConnectTextRange;
	style: ConnectArrowStyleOptions;
	identifier?: string;
	sourceExcluded?: boolean;
	targetExcluded?: boolean;
	precomputedSnapshot?: DocumentAnalysisSnapshot;
}

export type BuildConnectArrowResult =
	| {
			ok: true;
			arrowId: string;
			isBox: boolean;
			changes: TextChangeSpec[];
	  }
	| {
			ok: false;
			reason: ConnectValidationReason;
			message: string;
	  };

export interface ArrowEditInitialState {
	identifier: string;
	color: string;
	boxColor: string;
	arrowType: string;
	isBox: boolean;
	track: string;
	arrowhead: "default" | "double";
	lineStyle: ArrowLineStyle;
	label: string;
	labelOrientation?: LabelOrientation;
	endCount: number;
}

export const ARROW_TOKEN_REGEX = /{([^{}\r\n]+)}/g;

function isSpaceOrTab(ch: string): boolean {
	return ch === " " || ch === "\t";
}

function isWhitespace(ch: string): boolean {
	return ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
}

const SPACE_PAD_256 = " ".repeat(256);

function spacesOfLen(len: number): string {
	if (len <= 0) return "";
	if (len <= 256) return SPACE_PAD_256.slice(0, len);
	return " ".repeat(len);
}

/**
 * Bounded conservative identifier extraction matching `arrowSourceToArrowIdentifierData`
 * lines 71-125 (`split("|")[0]` minus single leading `/`) without object/array allocations.
 * Never scans past `end`.
 */
export function extractConservativeArrowIdentifier(
	source: string,
	start: number,
	end: number
): string {
	let pipe = start;
	while (pipe < end && source.charCodeAt(pipe) !== 124) {
		pipe += 1;
	}
	let idStart = start;
	if (idStart < pipe && source.charCodeAt(idStart) === 47) {
		idStart += 1;
	}
	if (idStart >= pipe) return "";
	const id = source.slice(idStart, pipe);
	return id.trim() ? id : "";
}

function maskRangePreservingNewlines(text: string, start: number, end: number): string {
	if (end <= start) return "";
	let out = "";
	let runStart = start;
	for (let i = start; i < end; i++) {
		const code = text.charCodeAt(i);
		if (code === 10 || code === 13) {
			if (i > runStart) {
				out += spacesOfLen(i - runStart);
			}
			out += code === 10 ? "\n" : "\r";
			runStart = i + 1;
		}
	}
	if (runStart === start) {
		return spacesOfLen(end - start);
	}
	if (end > runStart) {
		out += spacesOfLen(end - runStart);
	}
	return out;
}

type BlockContainer =
	| { kind: "quote" }
	| { kind: "list"; minIndent: number };

interface ContainerCursor {
	pos: number;
	virtualSpaces: number;
}

function advanceColumns(
	text: string,
	cursor: ContainerCursor,
	limit: number,
	maxCols: number
): { cursor: ContainerCursor; cols: number } {
	let pos = cursor.pos;
	let virtualSpaces = cursor.virtualSpaces;
	let cols = 0;

	if (virtualSpaces > 0 && cols < maxCols) {
		const take = Math.min(virtualSpaces, maxCols - cols);
		virtualSpaces -= take;
		cols += take;
	}

	while (pos < limit && cols < maxCols) {
		const ch = text[pos];
		if (ch === " ") {
			pos += 1;
			cols += 1;
		} else if (ch === "\t") {
			const tabWidth = 4 - (cols % 4);
			pos += 1;
			if (cols + tabWidth <= maxCols) {
				cols += tabWidth;
			} else {
				const used = maxCols - cols;
				virtualSpaces = tabWidth - used;
				cols = maxCols;
			}
		} else {
			break;
		}
	}

	return { cursor: { pos, virtualSpaces }, cols };
}

function peekIndentColumns(
	text: string,
	cursor: ContainerCursor,
	limit: number
): { pos: number; cols: number } {
	let pos = cursor.pos;
	let cols = cursor.virtualSpaces;
	while (pos < limit) {
		const ch = text[pos];
		if (ch === " ") {
			cols += 1;
			pos += 1;
		} else if (ch === "\t") {
			cols += 4 - (cols % 4);
			pos += 1;
		} else {
			break;
		}
	}
	return { pos, cols };
}

function isRestBlank(text: string, pos: number, limit: number): boolean {
	for (let p = pos; p < limit; p++) {
		const ch = text[p];
		if (!isSpaceOrTab(ch) && ch !== "\r") {
			return false;
		}
	}
	return true;
}

function matchExistingContainers(
	docText: string,
	lineStart: number,
	lineEnd: number,
	containers: readonly BlockContainer[]
): { matchedCount: number; cursor: ContainerCursor; isBlank: boolean } {
	let cursor: ContainerCursor = { pos: lineStart, virtualSpaces: 0 };
	let matchedCount = 0;

	for (const container of containers) {
		const indent = peekIndentColumns(docText, cursor, lineEnd);
		const blank = isRestBlank(docText, indent.pos, lineEnd);

		if (container.kind === "quote") {
			if (!blank && indent.cols <= 3 && docText[indent.pos] === ">") {
				const nextPos = indent.pos + 1;
				if (nextPos < lineEnd && docText[nextPos] === " ") {
					cursor = { pos: nextPos + 1, virtualSpaces: 0 };
				} else if (nextPos < lineEnd && docText[nextPos] === "\t") {
					// A tab immediately after `>` supplies the optional 1-space separator plus 3 spaces
					cursor = { pos: nextPos + 1, virtualSpaces: 3 };
				} else {
					cursor = { pos: nextPos, virtualSpaces: 0 };
				}
				matchedCount += 1;
			} else {
				break;
			}
		} else {
			// Per CommonMark §5.2, blank lines remain inside an open list item;
			// non-blank lines must be indented at least `minIndent` columns.
			if (blank) {
				cursor = { pos: indent.pos, virtualSpaces: 0 };
				matchedCount += 1;
			} else if (indent.cols >= container.minIndent) {
				cursor = advanceColumns(docText, cursor, lineEnd, container.minIndent).cursor;
				matchedCount += 1;
			} else {
				break;
			}
		}
	}

	const afterAll = peekIndentColumns(docText, cursor, lineEnd);
	return {
		matchedCount,
		cursor,
		isBlank: isRestBlank(docText, afterAll.pos, lineEnd)
	};
}

function parseLineContainers(
	docText: string,
	lineStart: number,
	lineEnd: number,
	containers: BlockContainer[],
	inParagraph: boolean
): { pos: number; relIndent: number; isBlank: boolean; containerChanged: boolean } {
	const prevDepth = containers.length;
	const matched = matchExistingContainers(docText, lineStart, lineEnd, containers);
	containers.length = matched.matchedCount;
	let containerChanged = matched.matchedCount !== prevDepth;

	if (matched.isBlank) {
		return { pos: matched.cursor.pos, relIndent: 0, isBlank: true, containerChanged };
	}

	let cursor = matched.cursor;
	while (cursor.pos < lineEnd) {
		const indent = peekIndentColumns(docText, cursor, lineEnd);
		if (isRestBlank(docText, indent.pos, lineEnd)) {
			return { pos: indent.pos, relIndent: 0, isBlank: true, containerChanged };
		}

		// Per CommonMark §4.5/§5.1/§5.2, 4+ spaces relative to the active container
		// begins an indented code block rather than a container marker or opening fence.
		if (indent.cols > 3) {
			return { pos: indent.pos, relIndent: indent.cols, isBlank: false, containerChanged };
		}

		const p = indent.pos;
		const ch = docText[p];
		const interruptingParagraph = inParagraph && !containerChanged;

		// Blockquote / Obsidian callout marker (`>`)
		if (ch === ">") {
			containers.push({ kind: "quote" });
			containerChanged = true;
			const nextPos = p + 1;
			if (nextPos < lineEnd && docText[nextPos] === " ") {
				cursor = { pos: nextPos + 1, virtualSpaces: 0 };
			} else if (nextPos < lineEnd && docText[nextPos] === "\t") {
				cursor = { pos: nextPos + 1, virtualSpaces: 3 };
			} else {
				cursor = { pos: nextPos, virtualSpaces: 0 };
			}
			continue;
		}

		// Unordered list marker (`-`, `*`, `+` followed by space/tab)
		if ((ch === "-" || ch === "*" || ch === "+") && p + 1 < lineEnd && isSpaceOrTab(docText[p + 1])) {
			const markerIndent = peekIndentColumns(docText, { pos: p + 1, virtualSpaces: 0 }, lineEnd);
			// Per CommonMark §5.2, an empty list item cannot interrupt a paragraph.
			if (interruptingParagraph && isRestBlank(docText, markerIndent.pos, lineEnd)) {
				return { pos: p, relIndent: indent.cols, isBlank: false, containerChanged };
			}
			const contentGap = markerIndent.cols >= 5 ? 1 : markerIndent.cols;
			containers.push({ kind: "list", minIndent: indent.cols + 1 + contentGap });
			containerChanged = true;
			if (markerIndent.cols >= 5) {
				return {
					pos: markerIndent.pos,
					relIndent: markerIndent.cols - 1,
					isBlank: false,
					containerChanged
				};
			}
			cursor = { pos: markerIndent.pos, virtualSpaces: 0 };
			continue;
		}

		// Ordered list marker (`1.` or `1)` up to 9 digits followed by space/tab)
		if (ch >= "0" && ch <= "9") {
			let d = p;
			while (d < lineEnd && d - p < 9 && docText[d] >= "0" && docText[d] <= "9") {
				d += 1;
			}
			if (
				d < lineEnd &&
				(docText[d] === "." || docText[d] === ")") &&
				d + 1 < lineEnd &&
				isSpaceOrTab(docText[d + 1])
			) {
				const isOneDigit = d - p === 1 && docText[p] === "1";
				const markerIndent = peekIndentColumns(docText, { pos: d + 1, virtualSpaces: 0 }, lineEnd);
				// Per CommonMark §5.2, only a non-empty ordered list starting with `1`
				// can interrupt an active paragraph.
				if (
					interruptingParagraph &&
					(!isOneDigit || isRestBlank(docText, markerIndent.pos, lineEnd))
				) {
					return { pos: p, relIndent: indent.cols, isBlank: false, containerChanged };
				}
				const markerWidth = d - p + 1;
				const contentGap = markerIndent.cols >= 5 ? 1 : markerIndent.cols;
				containers.push({ kind: "list", minIndent: indent.cols + markerWidth + contentGap });
				containerChanged = true;
				if (markerIndent.cols >= 5) {
					return {
						pos: markerIndent.pos,
						relIndent: markerIndent.cols - 1,
						isBlank: false,
						containerChanged
					};
				}
				cursor = { pos: markerIndent.pos, virtualSpaces: 0 };
				continue;
			}
		}

		return { pos: p, relIndent: indent.cols, isBlank: false, containerChanged };
	}

	return { pos: cursor.pos, relIndent: 0, isBlank: true, containerChanged };
}

function isAtxHeadingLine(docText: string, pos: number, lineEnd: number): boolean {
	if (pos >= lineEnd || docText[pos] !== "#") return false;
	let p = pos;
	while (p < lineEnd && docText[p] === "#" && p - pos < 6) {
		p += 1;
	}
	return p === lineEnd || docText[p] === "\r" || isSpaceOrTab(docText[p]);
}

function isThematicBreakLine(docText: string, pos: number, lineEnd: number): boolean {
	if (pos >= lineEnd) return false;
	const marker = docText[pos];
	if (marker !== "-" && marker !== "*" && marker !== "_") return false;

	let count = 0;
	for (let p = pos; p < lineEnd; p++) {
		const ch = docText[p];
		if (ch === marker) {
			count += 1;
		} else if (!isSpaceOrTab(ch) && ch !== "\r") {
			return false;
		}
	}
	return count >= 3;
}

function isSetextHeadingUnderline(docText: string, pos: number, lineEnd: number): boolean {
	if (pos >= lineEnd) return false;
	const marker = docText[pos];
	if (marker !== "=" && marker !== "-") return false;

	let p = pos;
	while (p < lineEnd && docText[p] === marker) {
		p += 1;
	}
	while (p < lineEnd && (isSpaceOrTab(docText[p]) || docText[p] === "\r")) {
		p += 1;
	}
	return p === lineEnd;
}

function parseFenceOpener(
	docText: string,
	pos: number,
	lineEnd: number,
	relIndent: number
): { fenceChar: "`" | "~"; fenceLen: number } | null {
	const fenceChar = relIndent <= 3 && pos < lineEnd ? docText[pos] : "";
	if (fenceChar !== "`" && fenceChar !== "~") return null;
	let fenceEnd = pos;
	while (fenceEnd < lineEnd && docText[fenceEnd] === fenceChar) {
		fenceEnd++;
	}
	const fenceLen = fenceEnd - pos;
	if (fenceLen < 3) return null;
	// CommonMark: backtick fence info strings cannot contain backticks
	if (fenceChar === "`") {
		for (let p = fenceEnd; p < lineEnd; p++) {
			if (docText[p] === "`") return null;
		}
	}
	return { fenceChar, fenceLen };
}

const RAW_HTML_BLOCK_OPEN_RE = /^<(?:(?:pre|script|style|textarea)(?=[\s>/]|$)|!--)/i;

function isType1HtmlBlockTag(tag: string): boolean {
	return tag === "pre" || tag === "script" || tag === "style" || tag === "textarea";
}

function findLineStartBounded(
	ctx: ScanContext,
	pos: number
): { lineStart: number; aborted: boolean } {
	const { docText, budget } = ctx;
	let p = Math.min(pos, ctx.n) - 1;
	const maxSteps = Math.max(0, Math.floor(budget.availableNormalUnits() / 2));
	const stopMin = Math.max(-1, p - maxSteps);
	let steps = 0;
	while (p > stopMin) {
		steps += 1;
		if (docText[p] === "\n") {
			if (!budget.charge("sourceText", steps) || !budget.charge("grammarState", steps)) {
				return { lineStart: 0, aborted: true };
			}
			return { lineStart: p + 1, aborted: false };
		}
		p -= 1;
	}
	if (!budget.charge("sourceText", Math.max(1, steps)) || !budget.charge("grammarState", Math.max(1, steps))) {
		return { lineStart: 0, aborted: true };
	}
	if (p >= 0 && docText[p] !== "\n") {
		budget.markExhausted();
		return { lineStart: 0, aborted: true };
	}
	return { lineStart: 0, aborted: false };
}

function isRestBlankUntilNewlineOrEofBounded(
	ctx: ScanContext,
	startPos: number
): { blank: boolean; endPos: number; aborted: boolean } {
	const { docText, n, budget } = ctx;
	const maxSteps = Math.max(0, Math.floor(budget.availableNormalUnits() / 2));
	const limit = Math.min(n, startPos + maxSteps);
	let p = startPos;
	let steps = 0;
	while (p < limit) {
		const ch = docText[p];
		steps += 1;
		if (ch === "\n") {
			if (!budget.charge("sourceText", steps) || !budget.charge("grammarState", steps)) {
				return { blank: false, endPos: p, aborted: true };
			}
			return { blank: true, endPos: p, aborted: false };
		}
		if (!isSpaceOrTab(ch) && ch !== "\r") {
			if (!budget.charge("sourceText", steps) || !budget.charge("grammarState", steps)) {
				return { blank: false, endPos: p, aborted: true };
			}
			return { blank: false, endPos: p, aborted: false };
		}
		p += 1;
	}
	if (p < n) {
		budget.charge("sourceText", Math.max(1, steps));
		budget.markExhausted();
		return { blank: false, endPos: p, aborted: true };
	}
	if (steps > 0 && (!budget.charge("sourceText", steps) || !budget.charge("grammarState", steps))) {
		return { blank: false, endPos: p, aborted: true };
	}
	return { blank: true, endPos: n, aborted: false };
}

function findNewlineInRangeBounded(
	ctx: ScanContext,
	startPos: number,
	endPos: number
): { nlPos: number; aborted: boolean } {
	const { docText, budget } = ctx;
	const cappedEnd = Math.min(ctx.n, endPos);
	if (cappedEnd <= startPos) return { nlPos: -1, aborted: false };
	const avail = Math.floor(budget.availableNormalUnits() / 2);
	const scanEnd = Math.min(cappedEnd, startPos + avail);
	let steps = 0;
	for (let p = startPos; p < scanEnd; p++) {
		steps += 1;
		if (docText[p] === "\n") {
			if (!budget.charge("sourceText", steps) || !budget.charge("grammarState", steps)) {
				return { nlPos: -1, aborted: true };
			}
			return { nlPos: p, aborted: false };
		}
	}
	if (!budget.charge("sourceText", Math.max(1, steps)) || !budget.charge("grammarState", Math.max(1, steps))) {
		return { nlPos: -1, aborted: true };
	}
	if (scanEnd < cappedEnd) {
		budget.markExhausted();
		return { nlPos: -1, aborted: true };
	}
	return { nlPos: -1, aborted: false };
}

function isLineStartHtmlBlockBounded(
	ctx: ScanContext,
	openPos: number,
	containers: readonly BlockContainer[],
	lineStartHint?: number
): { isBlock: boolean; aborted: boolean } {
	const info = checkIsLineStartWithContainersBounded(ctx, openPos, containers, lineStartHint);
	if (info.aborted) return { isBlock: false, aborted: true };
	return { isBlock: info.isLineStart, aborted: false };
}

function doesLineInterruptParagraphAtNewlineBounded(
	ctx: ScanContext,
	nextStart: number,
	containers: readonly BlockContainer[]
): { interrupted: boolean; aborted: boolean } {
	const { docText, n, budget } = ctx;
	if (nextStart >= n) return { interrupted: true, aborted: false };

	const maxWork = Math.max(0, Math.floor(budget.availableNormalUnits() / 2));
	if (maxWork <= containers.length + 4) {
		budget.charge("grammarState", 1);
		budget.markExhausted();
		return { interrupted: false, aborted: true };
	}

	// Scan only until `\n` (or until we know the line neither is blank nor opens a fence/thematic/setext line)
	const scanLimit = Math.min(n, nextStart + maxWork);
	let p = nextStart;
	let matchedCount = 0;
	let cursor: ContainerCursor = { pos: nextStart, virtualSpaces: 0 };

	// Fast budgeted prefix check: match existing containers up to `\n`
	const peekColsUntilNl = (c: ContainerCursor): { pos: number; cols: number; hitNl: boolean } => {
		let cur = c.pos;
		let cols = c.virtualSpaces;
		while (cur < scanLimit) {
			const ch = docText[cur];
			if (ch === "\n") return { pos: cur, cols, hitNl: true };
			if (ch === " ") {
				cols += 1;
				cur += 1;
			} else if (ch === "\t") {
				cols += 4 - (cols % 4);
				cur += 1;
			} else {
				return { pos: cur, cols, hitNl: false };
			}
		}
		return { pos: cur, cols, hitNl: cur >= n };
	};

	const advanceColsUntilNl = (c: ContainerCursor, targetCols: number): ContainerCursor => {
		let cur = c.pos;
		let vs = c.virtualSpaces;
		let cols = 0;
		if (vs > 0 && cols < targetCols) {
			const take = Math.min(vs, targetCols - cols);
			vs -= take;
			cols += take;
		}
		while (cur < scanLimit && cols < targetCols) {
			const ch = docText[cur];
			if (ch === "\n") break;
			if (ch === " ") {
				cur += 1;
				cols += 1;
			} else if (ch === "\t") {
				const tw = 4 - (cols % 4);
				cur += 1;
				if (cols + tw <= targetCols) {
					cols += tw;
				} else {
					vs = tw - (targetCols - cols);
					cols = targetCols;
				}
			} else {
				break;
			}
		}
		return { pos: cur, virtualSpaces: vs };
	};

	for (const container of containers) {
		const ind = peekColsUntilNl(cursor);
		if (ind.pos >= scanLimit && scanLimit < n) {
			const spent = Math.max(1, ind.pos - nextStart);
			budget.charge("sourceText", spent);
			budget.markExhausted();
			return { interrupted: false, aborted: true };
		}
		const blank = ind.hitNl || docText[ind.pos] === "\r" ? true : false;
		if (container.kind === "quote") {
			if (!blank && ind.cols <= 3 && docText[ind.pos] === ">") {
				const np = ind.pos + 1;
				if (np < n && docText[np] === " ") cursor = { pos: np + 1, virtualSpaces: 0 };
				else if (np < n && docText[np] === "\t") cursor = { pos: np + 1, virtualSpaces: 3 };
				else cursor = { pos: np, virtualSpaces: 0 };
				matchedCount += 1;
			} else {
				break;
			}
		} else {
			if (blank) {
				if (docText[ind.pos] === "\r") {
					// Confirm rest is blank until `\n`
					p = ind.pos;
					while (p < scanLimit && docText[p] !== "\n" && (isSpaceOrTab(docText[p]) || docText[p] === "\r")) {
						p += 1;
					}
					if (p < scanLimit && docText[p] !== "\n") {
						break;
					}
				}
				cursor = { pos: ind.pos, virtualSpaces: 0 };
				matchedCount += 1;
			} else if (ind.cols >= container.minIndent) {
				cursor = advanceColsUntilNl(cursor, container.minIndent);
				matchedCount += 1;
			} else {
				break;
			}
		}
	}

	const containerChanged = matchedCount !== containers.length;
	const afterAll = peekColsUntilNl(cursor);
	if (afterAll.pos >= scanLimit && scanLimit < n) {
		const spent = Math.max(1, afterAll.pos - nextStart);
		budget.charge("sourceText", spent);
		budget.markExhausted();
		return { interrupted: false, aborted: true };
	}

	let checkBlankPos = afterAll.pos;
	while (
		checkBlankPos < scanLimit &&
		docText[checkBlankPos] !== "\n" &&
		(isSpaceOrTab(docText[checkBlankPos]) || docText[checkBlankPos] === "\r")
	) {
		checkBlankPos += 1;
	}
	const isBlankAfter = checkBlankPos === n || docText[checkBlankPos] === "\n";
	if (checkBlankPos >= scanLimit && scanLimit < n) {
		const spent = Math.max(1, checkBlankPos - nextStart);
		budget.charge("sourceText", spent);
		budget.markExhausted();
		return { interrupted: false, aborted: true };
	}
	if (isBlankAfter) {
		const cost = Math.max(1, checkBlankPos - nextStart + 1);
		if (!budget.charge("sourceText", cost) || !budget.charge("grammarState", cost + containers.length)) {
			return { interrupted: false, aborted: true };
		}
		return { interrupted: true, aborted: false };
	}

	// Probe new containers (`>`, `-`, `*`, `+`, `1.`) starting at `afterAll`
	let cur = cursor;
	let probeAdded = 0;
	let finalRelIndent = afterAll.cols;
	let finalPos = afterAll.pos;
	let probeChanged = containerChanged;

	while (cur.pos < scanLimit) {
		const ind = peekColsUntilNl(cur);
		if (ind.pos >= scanLimit && scanLimit < n) {
			budget.charge("sourceText", Math.max(1, ind.pos - nextStart));
			budget.markExhausted();
			return { interrupted: false, aborted: true };
		}
		let bp = ind.pos;
		while (bp < scanLimit && docText[bp] !== "\n" && (isSpaceOrTab(docText[bp]) || docText[bp] === "\r")) {
			bp += 1;
		}
		if (bp >= scanLimit && scanLimit < n) {
			budget.charge("sourceText", Math.max(1, bp - nextStart));
			budget.markExhausted();
			return { interrupted: false, aborted: true };
		}
		if (bp === n || docText[bp] === "\n") {
			const cost = Math.max(1, bp - nextStart + 1);
			if (!budget.charge("sourceText", cost) || !budget.charge("grammarState", cost + containers.length + probeAdded)) {
				return { interrupted: false, aborted: true };
			}
			return { interrupted: true, aborted: false };
		}

		finalPos = ind.pos;
		finalRelIndent = ind.cols;
		if (ind.cols > 3) break;

		const q = ind.pos;
		const ch = docText[q];
		const interruptingParagraph = !probeChanged;

		if (ch === ">") {
			probeAdded += 1;
			probeChanged = true;
			const np = q + 1;
			if (np < scanLimit && docText[np] === " ") cur = { pos: np + 1, virtualSpaces: 0 };
			else if (np < scanLimit && docText[np] === "\t") cur = { pos: np + 1, virtualSpaces: 3 };
			else cur = { pos: np, virtualSpaces: 0 };
			continue;
		}
		if ((ch === "-" || ch === "*" || ch === "+") && q + 1 < scanLimit && docText[q + 1] !== "\n" && isSpaceOrTab(docText[q + 1])) {
			const mi = peekColsUntilNl({ pos: q + 1, virtualSpaces: 0 });
			let mbp = mi.pos;
			while (mbp < scanLimit && docText[mbp] !== "\n" && (isSpaceOrTab(docText[mbp]) || docText[mbp] === "\r")) {
				mbp += 1;
			}
			if (mbp >= scanLimit && scanLimit < n) {
				budget.charge("sourceText", Math.max(1, mbp - nextStart));
				budget.markExhausted();
				return { interrupted: false, aborted: true };
			}
			const markerRestBlank = mbp === n || docText[mbp] === "\n";
			if (interruptingParagraph && markerRestBlank) {
				break;
			}
			probeAdded += 1;
			probeChanged = true;
			if (mi.cols >= 5) {
				finalPos = mi.pos;
				finalRelIndent = mi.cols - 1;
				break;
			}
			cur = { pos: mi.pos, virtualSpaces: 0 };
			continue;
		}
		if (ch >= "0" && ch <= "9") {
			let d = q;
			while (d < scanLimit && d - q < 9 && docText[d] >= "0" && docText[d] <= "9") d += 1;
			if (
				d < scanLimit &&
				(docText[d] === "." || docText[d] === ")") &&
				d + 1 < scanLimit &&
				docText[d + 1] !== "\n" &&
				isSpaceOrTab(docText[d + 1])
			) {
				const isOne = d - q === 1 && docText[q] === "1";
				const mi = peekColsUntilNl({ pos: d + 1, virtualSpaces: 0 });
				let mbp = mi.pos;
				while (mbp < scanLimit && docText[mbp] !== "\n" && (isSpaceOrTab(docText[mbp]) || docText[mbp] === "\r")) {
					mbp += 1;
				}
				if (mbp >= scanLimit && scanLimit < n) {
					budget.charge("sourceText", Math.max(1, mbp - nextStart));
					budget.markExhausted();
					return { interrupted: false, aborted: true };
				}
				const markerRestBlank = mbp === n || docText[mbp] === "\n";
				if (interruptingParagraph && (!isOne || markerRestBlank)) {
					break;
				}
				probeAdded += 1;
				probeChanged = true;
				if (mi.cols >= 5) {
					finalPos = mi.pos;
					finalRelIndent = mi.cols - 1;
					break;
				}
				cur = { pos: mi.pos, virtualSpaces: 0 };
				continue;
			}
		}
		break;
	}

	if (probeAdded > 0) {
		const cost = Math.max(1, finalPos - nextStart + 1);
		if (!budget.charge("sourceText", cost) || !budget.charge("grammarState", cost + containers.length + probeAdded)) {
			return { interrupted: false, aborted: true };
		}
		return { interrupted: true, aborted: false };
	}

	let maxInspectedPos = finalPos;
	if (finalRelIndent <= 3) {
		const ch = finalPos < n ? docText[finalPos] : "";
		if (ch === "#") {
			let hp = finalPos;
			while (hp < scanLimit && docText[hp] === "#" && hp - finalPos < 6) hp += 1;
			maxInspectedPos = Math.max(maxInspectedPos, hp);
			const interrupted = hp === n || docText[hp] === "\n" || docText[hp] === "\r" || isSpaceOrTab(docText[hp]);
			const cost = Math.max(1, maxInspectedPos - nextStart + 1);
			if (!budget.charge("sourceText", cost) || !budget.charge("grammarState", cost + containers.length)) {
				return { interrupted: false, aborted: true };
			}
			return { interrupted, aborted: false };
		}
		if (ch === "`" || ch === "~") {
			let fe = finalPos;
			while (fe < scanLimit && docText[fe] === ch) fe += 1;
			maxInspectedPos = Math.max(maxInspectedPos, fe);
			if (fe >= scanLimit && scanLimit < n) {
				budget.charge("sourceText", Math.max(1, maxInspectedPos - nextStart));
				budget.markExhausted();
				return { interrupted: false, aborted: true };
			}
			if (fe - finalPos >= 3) {
				if (ch === "`") {
					let ip = fe;
					while (ip < scanLimit && docText[ip] !== "\n") {
						if (docText[ip] === "`") {
							maxInspectedPos = Math.max(maxInspectedPos, ip);
							const cost = Math.max(1, maxInspectedPos - nextStart + 1);
							if (!budget.charge("sourceText", cost) || !budget.charge("grammarState", cost + containers.length)) {
								return { interrupted: false, aborted: true };
							}
							return { interrupted: false, aborted: false };
						}
						ip += 1;
					}
					maxInspectedPos = Math.max(maxInspectedPos, ip);
					if (ip >= scanLimit && scanLimit < n) {
						budget.charge("sourceText", Math.max(1, maxInspectedPos - nextStart));
						budget.markExhausted();
						return { interrupted: false, aborted: true };
					}
					const cost = Math.max(1, maxInspectedPos - nextStart + 1);
					if (!budget.charge("sourceText", cost) || !budget.charge("grammarState", cost + containers.length)) {
						return { interrupted: false, aborted: true };
					}
					return { interrupted: true, aborted: false };
				}
				const cost = Math.max(1, maxInspectedPos - nextStart + 1);
				if (!budget.charge("sourceText", cost) || !budget.charge("grammarState", cost + containers.length)) {
					return { interrupted: false, aborted: true };
				}
				return { interrupted: true, aborted: false };
			}
		}
		if (ch === "-" || ch === "*" || ch === "_") {
			let count = 0;
			let tp = finalPos;
			while (tp < scanLimit && docText[tp] !== "\n") {
				const tc = docText[tp];
				if (tc === ch) count += 1;
				else if (!isSpaceOrTab(tc) && tc !== "\r") break;
				tp += 1;
			}
			maxInspectedPos = Math.max(maxInspectedPos, tp);
			if (tp >= scanLimit && scanLimit < n) {
				budget.charge("sourceText", Math.max(1, maxInspectedPos - nextStart));
				budget.markExhausted();
				return { interrupted: false, aborted: true };
			}
			if ((tp === n || docText[tp] === "\n") && count >= 3) {
				const cost = Math.max(1, maxInspectedPos - nextStart + 1);
				if (!budget.charge("sourceText", cost) || !budget.charge("grammarState", cost + containers.length)) {
					return { interrupted: false, aborted: true };
				}
				return { interrupted: true, aborted: false };
			}
		}
		if (ch === "=" || ch === "-") {
			if (matchedCount === containers.length) {
				let sp = finalPos;
				while (sp < scanLimit && docText[sp] === ch) sp += 1;
				while (sp < scanLimit && docText[sp] !== "\n" && (isSpaceOrTab(docText[sp]) || docText[sp] === "\r")) sp += 1;
				maxInspectedPos = Math.max(maxInspectedPos, sp);
				if (sp >= scanLimit && scanLimit < n) {
					budget.charge("sourceText", Math.max(1, maxInspectedPos - nextStart));
					budget.markExhausted();
					return { interrupted: false, aborted: true };
				}
				if (sp === n || docText[sp] === "\n") {
					const cost = Math.max(1, maxInspectedPos - nextStart + 1);
					if (!budget.charge("sourceText", cost) || !budget.charge("grammarState", cost + containers.length)) {
						return { interrupted: false, aborted: true };
					}
					return { interrupted: true, aborted: false };
				}
			}
		}
		if (ch === "<") {
			const htmlSlice = docText.slice(finalPos, Math.min(scanLimit, finalPos + 16));
			const nlInSlice = htmlSlice.indexOf("\n");
			const boundedHtml = nlInSlice === -1 ? htmlSlice : htmlSlice.slice(0, nlInSlice);
			maxInspectedPos = Math.max(maxInspectedPos, finalPos + boundedHtml.length);
			const cost = Math.max(1, maxInspectedPos - nextStart + 1);
			if (!budget.charge("sourceText", cost) || !budget.charge("grammarState", cost + containers.length)) {
				return { interrupted: false, aborted: true };
			}
			return { interrupted: RAW_HTML_BLOCK_OPEN_RE.test(boundedHtml), aborted: false };
		}
	}

	const finalCost = Math.max(1, maxInspectedPos - nextStart + 1);
	if (!budget.charge("sourceText", finalCost) || !budget.charge("grammarState", finalCost + containers.length)) {
		return { interrupted: false, aborted: true };
	}
	return { interrupted: false, aborted: false };
}

function doesInlineHtmlLineInterruptBounded(
	ctx: ScanContext,
	newlinePos: number,
	inParagraph: boolean,
	containers: readonly BlockContainer[]
): { interrupted: boolean; aborted: boolean } {
	if (!inParagraph) return { interrupted: true, aborted: false };
	return doesLineInterruptParagraphAtNewlineBounded(ctx, newlinePos + 1, containers);
}

function parseExcludedHtmlOpenTagBounded(
	ctx: ScanContext,
	openPos: number,
	inParagraph: boolean,
	containers: readonly BlockContainer[],
	expectedTag?: string
): { tag: string; end: number; selfClosing: boolean; aborted: boolean } | null {
	const { docText, n, budget } = ctx;
	if (openPos >= n || docText[openPos] !== "<") return null;

	let nameEnd = openPos + 1;
	while (nameEnd < n && nameEnd - (openPos + 1) < 10) {
		const code = docText.charCodeAt(nameEnd);
		const isAsciiLetter = (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
		if (!isAsciiLetter) break;
		nameEnd += 1;
	}
	if (nameEnd === openPos + 1 || nameEnd >= n) return null;

	const tag = docText.slice(openPos + 1, nameEnd).toLowerCase();
	if (expectedTag ? tag !== expectedTag : tag !== "code" && !isType1HtmlBlockTag(tag)) {
		return null;
	}

	const afterName = docText[nameEnd];
	if (afterName !== ">" && afterName !== "/" && !isWhitespace(afterName)) {
		return null;
	}

	const headerCost = nameEnd - openPos + 1;
	if (!budget.charge("sourceText", headerCost) || !budget.charge("grammarState", headerCost)) {
		return { tag, end: -1, selfClosing: false, aborted: true };
	}

	const allowInterrupt = isType1HtmlBlockTag(tag);
	const maxSteps = Math.max(0, Math.floor(budget.availableNormalUnits() / 2));
	const limit = Math.min(n, nameEnd + maxSteps);
	let p = nameEnd;
	let quote: "'" | '"' | null = null;
	let steps = 0;

	while (p < limit) {
		const ch = docText[p];
		steps += 1;
		if (ch === "\n" && !allowInterrupt) {
			if (!budget.charge("sourceText", steps) || !budget.charge("grammarState", steps)) {
				return { tag, end: -1, selfClosing: false, aborted: true };
			}
			steps = 0;
			const intr = doesInlineHtmlLineInterruptBounded(ctx, p, inParagraph, containers);
			if (intr.aborted) {
				return { tag, end: -1, selfClosing: false, aborted: true };
			}
			if (intr.interrupted) {
				return null;
			}
		}
		if (quote !== null) {
			if (ch === quote) {
				quote = null;
			}
			p += 1;
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			p += 1;
			continue;
		}
		if (ch === "<") {
			if (steps > 0 && (!budget.charge("sourceText", steps) || !budget.charge("grammarState", steps))) {
				return { tag, end: -1, selfClosing: false, aborted: true };
			}
			return null;
		}
		if (ch === ">") {
			if (!budget.charge("sourceText", steps) || !budget.charge("grammarState", steps)) {
				return { tag, end: -1, selfClosing: false, aborted: true };
			}
			return {
				tag,
				end: p + 1,
				selfClosing: p > nameEnd && docText[p - 1] === "/",
				aborted: false
			};
		}
		p += 1;
	}

	if (p < n) {
		budget.charge("sourceText", Math.max(1, steps));
		budget.markExhausted();
		return { tag, end: -1, selfClosing: false, aborted: true };
	}
	if (steps > 0 && (!budget.charge("sourceText", steps) || !budget.charge("grammarState", steps))) {
		return { tag, end: -1, selfClosing: false, aborted: true };
	}
	return null;
}

function parseExcludedHtmlCloseTagBounded(
	ctx: ScanContext,
	pos: number,
	expectedTag: string,
	allowInterrupt: boolean,
	inParagraph: boolean,
	containers: readonly BlockContainer[]
): { end: number; aborted: boolean } {
	const { docText, n, budget } = ctx;
	if (pos + 2 + expectedTag.length >= n || docText[pos] !== "<" || docText[pos + 1] !== "/") {
		return { end: -1, aborted: false };
	}
	const prefixEnd = pos + 2 + expectedTag.length;
	if (!budget.charge("sourceText", prefixEnd - pos) || !budget.charge("grammarState", prefixEnd - pos)) {
		return { end: -1, aborted: true };
	}
	if (docText.slice(pos + 2, prefixEnd).toLowerCase() !== expectedTag) {
		return { end: -1, aborted: false };
	}
	const maxSteps = Math.max(0, Math.floor(budget.availableNormalUnits() / 2));
	const limit = Math.min(n, prefixEnd + maxSteps);
	let p = prefixEnd;
	let steps = 0;
	while (p < limit && isWhitespace(docText[p])) {
		steps += 1;
		if (docText[p] === "\n" && !allowInterrupt) {
			if (!budget.charge("sourceText", steps) || !budget.charge("grammarState", steps)) {
				return { end: -1, aborted: true };
			}
			steps = 0;
			const intr = doesInlineHtmlLineInterruptBounded(ctx, p, inParagraph, containers);
			if (intr.aborted) return { end: -1, aborted: true };
			if (intr.interrupted) return { end: -1, aborted: false };
		}
		p += 1;
	}
	if (steps > 0 && (!budget.charge("sourceText", steps) || !budget.charge("grammarState", steps))) {
		return { end: -1, aborted: true };
	}
	if (p < n && isWhitespace(docText[p]) && p >= limit) {
		budget.markExhausted();
		return { end: -1, aborted: true };
	}
	return { end: p < n && docText[p] === ">" ? p + 1 : -1, aborted: false };
}

type WorkCategory =
	| "sourceText"
	| "grammarState"
	| "idInventory"
	| "rangesTokens"
	| "snapshotTermination";

class WorkBudget {
	readonly limit: number;
	readonly reserve: number;
	sourceText = 0;
	grammarState = 0;
	idInventory = 0;
	rangesTokens = 0;
	snapshotTermination = 0;
	total = 0;
	exhausted = false;
	private hadExhaustion = false;
	private exhaustedStage: AnalysisStage | null = null;
	private currentStage: AnalysisStage = "inventory";
	private terminationPhase = false;
	private readonly stageWorkCaps?: Partial<Record<AnalysisStage, number>>;
	private currentStageCap: number | undefined;
	readonly stages: AnalysisStageWorkMetrics = {
		inventory: 0,
		crNormalization: 0,
		grammar: 0,
		extraction: 0,
		unsafeDependency: 0,
		relationshipDiagnostics: 0,
		termination: 0
	};

	constructor(
		docLength: number,
		workBudgetOverride?: number,
		stageWorkCaps?: Partial<Record<AnalysisStage, number>>
	) {
		const defaultLimit = computeAnalysisWorkLimit(docLength);
		this.limit =
			workBudgetOverride !== undefined
				? Math.min(defaultLimit, Math.max(0, Math.floor(workBudgetOverride)))
				: defaultLimit;
		this.reserve = Math.min(INCOMPLETE_TERMINATION_RESERVE, this.limit);
		this.stageWorkCaps = stageWorkCaps;
		const initialCap = stageWorkCaps?.inventory;
		this.currentStageCap = initialCap !== undefined ? Math.floor(initialCap) : undefined;
	}

	setStage(stage: AnalysisStage): void {
		this.currentStage = stage;
		const stageCap = this.stageWorkCaps?.[stage];
		this.currentStageCap = stageCap !== undefined ? Math.floor(stageCap) : undefined;
	}

	markExhausted(): void {
		this.exhausted = true;
		this.hadExhaustion = true;
		if (this.exhaustedStage === null) {
			this.exhaustedStage = this.currentStage;
		}
	}

	setDynamicReserve(reserveUnits: number): void {
		const clamped = Math.max(INCOMPLETE_TERMINATION_RESERVE, Math.floor(reserveUnits));
		(this as { reserve: number }).reserve = Math.min(this.limit, clamped);
	}

	beginPhase3(terminationReserve: number): void {
		const clamped = Math.max(0, Math.floor(terminationReserve));
		(this as { reserve: number }).reserve = Math.min(this.limit, clamped);
		if (this.total <= this.limit - this.reserve) {
			this.exhausted = false;
		}
	}

	availableNormalUnits(): number {
		if (this.exhausted) return 0;
		const cap = this.terminationPhase ? this.limit : this.limit - this.reserve;
		const globalAvail = Math.max(0, cap - this.total);
		if (this.currentStageCap !== undefined) {
			const stageAvail = Math.max(0, this.currentStageCap - this.stages[this.currentStage]);
			return Math.min(globalAvail, stageAvail);
		}
		return globalAvail;
	}

	charge(category: WorkCategory, units: number): boolean {
		if (!Number.isFinite(units) || units <= 0) return !this.exhausted;
		if (this.exhausted) return false;
		const cap = this.terminationPhase ? this.limit : this.limit - this.reserve;
		if (
			this.total + units > cap ||
			(this.currentStageCap !== undefined &&
				this.stages[this.currentStage] + units > this.currentStageCap)
		) {
			this.exhausted = true;
			this.hadExhaustion = true;
			if (this.exhaustedStage === null) {
				this.exhaustedStage = this.currentStage;
			}
			return false;
		}
		this[category] += units;
		this.stages[this.currentStage] += units;
		this.total += units;
		return true;
	}

	enterTermination(): void {
		this.terminationPhase = true;
		this.currentStage = "termination";
	}

	chargeTermination(units: number): number {
		this.terminationPhase = true;
		this.currentStage = "termination";
		const remaining = Math.max(0, this.limit - this.total);
		const spent = Math.min(Math.max(0, units), remaining);
		this.snapshotTermination += spent;
		this.stages.termination += spent;
		this.total += spent;
		return spent;
	}

	toMetrics(): AnalysisWorkMetrics {
		return {
			limit: this.limit,
			total: this.total,
			sourceText: this.sourceText,
			grammarState: this.grammarState,
			idInventory: this.idInventory,
			rangesTokens: this.rangesTokens,
			snapshotTermination: this.snapshotTermination,
			budgetExhausted: this.hadExhaustion || this.exhausted,
			exhaustedStage: this.exhaustedStage,
			stages: { ...this.stages }
		};
	}
}

interface NegativeHighWaterMark {
	minPos: number;
	stopPos: number;
}

interface CodeNegativeMark extends NegativeHighWaterMark {
	inParagraph: boolean;
}

interface LineContainerPrefixCache {
	lineStart: number;
	containersLen: number;
	matched: boolean;
	containerEndPos: number;
	firstNonWsPos: number;
}

interface ScanContext {
	docText: string;
	rawDocText: string;
	n: number;
	budget: WorkBudget;
	noCodeCloserBeforeByLen: Map<number, CodeNegativeMark>;
	noHtmlCloserBeforeByTag: Map<string, NegativeHighWaterMark>;
	noDoubleDollarBefore: NegativeHighWaterMark | null;
	noStandaloneDoubleDollarBefore: NegativeHighWaterMark | null;
	noSingleDollarLineEnd: NegativeHighWaterMark | null;
	lastLineContainerPrefix: LineContainerPrefixCache | null;
}

function checkIsLineStartWithContainersBounded(
	ctx: ScanContext,
	openPos: number,
	containers: readonly BlockContainer[],
	lineStartHint?: number
): { isLineStart: boolean; lineStart: number; aborted: boolean } {
	let curLineStart: number;
	if (lineStartHint !== undefined) {
		curLineStart = lineStartHint;
	} else {
		const startRes = findLineStartBounded(ctx, openPos);
		if (startRes.aborted) return { isLineStart: false, lineStart: 0, aborted: true };
		curLineStart = startRes.lineStart;
	}

	const cached = ctx.lastLineContainerPrefix;
	if (
		cached &&
		cached.lineStart === curLineStart &&
		cached.containersLen === containers.length &&
		openPos >= cached.containerEndPos
	) {
		if (!ctx.budget.charge("grammarState", 1)) {
			return { isLineStart: false, lineStart: curLineStart, aborted: true };
		}
		return {
			isLineStart: cached.matched && openPos <= cached.firstNonWsPos,
			lineStart: curLineStart,
			aborted: false
		};
	}

	const { docText, n, budget } = ctx;
	const maxSteps = Math.max(0, Math.floor(budget.availableNormalUnits() / 2));
	const scanLimit = Math.min(n, curLineStart + maxSteps);
	let cursor: ContainerCursor = { pos: curLineStart, virtualSpaces: 0 };
	let matchedCount = 0;

	const peekColsUntilNl = (c: ContainerCursor): { pos: number; cols: number; hitNl: boolean } => {
		let cur = c.pos;
		let cols = c.virtualSpaces;
		while (cur < scanLimit) {
			const ch = docText[cur];
			if (ch === "\n") return { pos: cur, cols, hitNl: true };
			if (ch === " ") {
				cols += 1;
				cur += 1;
			} else if (ch === "\t") {
				cols += 4 - (cols % 4);
				cur += 1;
			} else {
				return { pos: cur, cols, hitNl: false };
			}
		}
		return { pos: cur, cols, hitNl: cur >= n };
	};

	const advanceColsUntilNl = (c: ContainerCursor, targetCols: number): ContainerCursor => {
		let cur = c.pos;
		let vs = c.virtualSpaces;
		let cols = 0;
		if (vs > 0 && cols < targetCols) {
			const take = Math.min(vs, targetCols - cols);
			vs -= take;
			cols += take;
		}
		while (cur < scanLimit && cols < targetCols) {
			const ch = docText[cur];
			if (ch === "\n") break;
			if (ch === " ") {
				cur += 1;
				cols += 1;
			} else if (ch === "\t") {
				const tw = 4 - (cols % 4);
				cur += 1;
				if (cols + tw <= targetCols) {
					cols += tw;
				} else {
					vs = tw - (targetCols - cols);
					cols = targetCols;
				}
			} else {
				break;
			}
		}
		return { pos: cur, virtualSpaces: vs };
	};

	for (const container of containers) {
		const ind = peekColsUntilNl(cursor);
		if (ind.pos >= scanLimit && scanLimit < n) {
			budget.charge("sourceText", Math.max(1, ind.pos - curLineStart));
			budget.markExhausted();
			return { isLineStart: false, lineStart: curLineStart, aborted: true };
		}
		const blank = ind.hitNl || (docText[ind.pos] === "\r" && (() => {
			let tp = ind.pos;
			while (tp < scanLimit && docText[tp] !== "\n" && (isSpaceOrTab(docText[tp]) || docText[tp] === "\r")) tp += 1;
			return tp === n || docText[tp] === "\n";
		})());
		if (container.kind === "quote") {
			if (!blank && ind.cols <= 3 && docText[ind.pos] === ">") {
				const np = ind.pos + 1;
				if (np < n && docText[np] === " ") cursor = { pos: np + 1, virtualSpaces: 0 };
				else if (np < n && docText[np] === "\t") cursor = { pos: np + 1, virtualSpaces: 3 };
				else cursor = { pos: np, virtualSpaces: 0 };
				matchedCount += 1;
			} else {
				break;
			}
		} else {
			if (blank) {
				cursor = { pos: ind.pos, virtualSpaces: 0 };
				matchedCount += 1;
			} else if (ind.cols >= container.minIndent) {
				cursor = advanceColsUntilNl(cursor, container.minIndent);
				matchedCount += 1;
			} else {
				break;
			}
		}
	}

	const containerEndPos = cursor.pos;
	let firstNonWsPos = containerEndPos;
	while (
		firstNonWsPos < scanLimit &&
		docText[firstNonWsPos] !== "\n" &&
		(isSpaceOrTab(docText[firstNonWsPos]) || docText[firstNonWsPos] === "\r")
	) {
		firstNonWsPos += 1;
	}
	if (firstNonWsPos >= scanLimit && scanLimit < n) {
		budget.charge("sourceText", Math.max(1, firstNonWsPos - curLineStart));
		budget.markExhausted();
		return { isLineStart: false, lineStart: curLineStart, aborted: true };
	}
	const cost = Math.max(1, firstNonWsPos - curLineStart + 1);
	if (!budget.charge("sourceText", cost) || !budget.charge("grammarState", cost + containers.length)) {
		return { isLineStart: false, lineStart: curLineStart, aborted: true };
	}

	const matched = matchedCount === containers.length;
	ctx.lastLineContainerPrefix = {
		lineStart: curLineStart,
		containersLen: containers.length,
		matched,
		containerEndPos,
		firstNonWsPos
	};

	if (openPos < containerEndPos) {
		if (!budget.charge("grammarState", Math.max(1, openPos - curLineStart) + containers.length)) {
			return { isLineStart: false, lineStart: curLineStart, aborted: true };
		}
		const exactMatch = matchExistingContainers(docText, curLineStart, openPos, containers);
		return {
			isLineStart:
				exactMatch.matchedCount === containers.length &&
				isRestBlank(docText, exactMatch.cursor.pos, openPos),
			lineStart: curLineStart,
			aborted: false
		};
	}

	return {
		isLineStart: matched && openPos <= firstNonWsPos,
		lineStart: curLineStart,
		aborted: false
	};
}

function isInsideNegativeMark(mark: NegativeHighWaterMark | null | undefined, pos: number): boolean {
	return mark !== null && mark !== undefined && pos >= mark.minPos && pos < mark.stopPos;
}

function mergeNegativeMark(
	existing: NegativeHighWaterMark | null | undefined,
	minPos: number,
	stopPos: number
): NegativeHighWaterMark {
	if (stopPos <= minPos) {
		return existing ?? { minPos, stopPos };
	}
	if (existing && minPos <= existing.stopPos && stopPos >= existing.minPos) {
		return {
			minPos: Math.min(existing.minPos, minPos),
			stopPos: Math.max(existing.stopPos, stopPos)
		};
	}
	if (!existing || stopPos - minPos >= existing.stopPos - existing.minPos) {
		return { minPos, stopPos };
	}
	return existing;
}

/**
 * Single forward pass collecting raw lexical `{...}` arrow identifiers across
 * the entire source (including Math/Code/HTML/Envelope) for allocation/collision
 * reservation only, fully accounted inside `WorkBudget`.
 */
function scanConservativeLexicalIdInventory(
	rawDocText: string,
	budget: WorkBudget
): { ids: Set<string>; lastOffsetById: Map<string, number>; complete: boolean } {
	const ids = new Set<string>();
	const lastOffsetById = new Map<string, number>();
	const n = rawDocText.length;
	let pos = 0;

	while (pos < n) {
		const avail = budget.availableNormalUnits();
		if (avail <= 0) {
			budget.charge("idInventory", 1);
			budget.markExhausted();
			return { ids, lastOffsetById, complete: false };
		}

		let open = -1;
		if (avail >= n - pos) {
			open = rawDocText.indexOf("{", pos);
			const scanned = open === -1 ? n - pos : open - pos + 1;
			if (!budget.charge("idInventory", scanned)) {
				return { ids, lastOffsetById, complete: false };
			}
			if (open === -1) {
				break;
			}
		} else {
			const end = pos + avail;
			let steps = 0;
			while (pos < end) {
				steps += 1;
				if (rawDocText[pos] === "{") {
					open = pos;
					break;
				}
				pos += 1;
			}
			if (!budget.charge("idInventory", steps)) {
				return { ids, lastOffsetById, complete: false };
			}
			if (open === -1) {
				budget.charge("idInventory", 1);
				budget.markExhausted();
				return { ids, lastOffsetById, complete: false };
			}
		}

		let lastOpen = open;
		let p = open + 1;
		const availInner = budget.availableNormalUnits();
		if (availInner < 10) {
			budget.charge("idInventory", Math.max(1, availInner));
			budget.markExhausted();
			return { ids, lastOffsetById, complete: false };
		}
		// Conservative reserve: 1 scan unit per inspected char + (8*innerLen + 8) for slice + arrowSourceToArrowIdentifierData
		const maxSteps = Math.max(0, Math.floor((availInner - 8) / 10));
		const innerLimit = Math.min(n, p + maxSteps);
		let steps = 0;
		let closedOrBroken = false;

		while (p < innerLimit) {
			const ch = rawDocText[p];
			steps += 1;
			if (ch === "\n" || ch === "\r") {
				if (!budget.charge("idInventory", steps)) {
					return { ids, lastOffsetById, complete: false };
				}
				pos = p + 1;
				closedOrBroken = true;
				break;
			}
			if (ch === "{") {
				lastOpen = p;
				p += 1;
				continue;
			}
			if (ch === "}") {
				const innerLen = p - lastOpen - 1;
				const parseCost = innerLen > 0 ? 8 * innerLen + 8 : 2;
				if (!budget.charge("idInventory", steps + parseCost)) {
					return { ids, lastOffsetById, complete: false };
				}
				if (innerLen > 0) {
					const identifier = extractConservativeArrowIdentifier(rawDocText, lastOpen + 1, p);
					if (identifier) {
						ids.add(identifier);
						lastOffsetById.set(identifier, lastOpen);
					}
				}
				pos = p + 1;
				closedOrBroken = true;
				break;
			}
			p += 1;
		}

		if (!closedOrBroken) {
			budget.charge("idInventory", steps);
			if (p < n) {
				budget.charge("idInventory", 1);
				budget.markExhausted();
				return { ids, lastOffsetById, complete: false };
			}
			pos = n;
		}
	}

	return { ids, lastOffsetById, complete: true };
}

function findExcludedHtmlCommentRangeEnd(
	ctx: ScanContext,
	openPos: number,
	inParagraph: boolean,
	containers: readonly BlockContainer[]
): { end: number; aborted: boolean } {
	const { docText, n, budget } = ctx;
	const cachedStop = ctx.noHtmlCloserBeforeByTag.get("<!--");
	if (isInsideNegativeMark(cachedStop, openPos + 4)) {
		if (!budget.charge("grammarState", 1)) {
			return { end: -1, aborted: true };
		}
		return { end: -1, aborted: false };
	}

	const blockRes = isLineStartHtmlBlockBounded(ctx, openPos, containers);
	if (blockRes.aborted) {
		return { end: -1, aborted: true };
	}
	const isBlockComment = blockRes.isBlock;
	const maxSteps = Math.max(0, Math.floor(budget.availableNormalUnits() / 2));
	const limit = Math.min(n, openPos + 4 + maxSteps);
	let k = openPos + 4;
	let steps = 4;

	while (k < limit) {
		steps += 1;
		if (docText[k] === "-" && docText[k + 1] === "-" && docText[k + 2] === ">") {
			if (!budget.charge("sourceText", steps) || !budget.charge("grammarState", steps)) {
				return { end: -1, aborted: true };
			}
			return { end: k + 3, aborted: false };
		}
		if (docText[k] === "\n") {
			if (!isBlockComment) {
				if (!budget.charge("sourceText", steps) || !budget.charge("grammarState", steps)) {
					return { end: -1, aborted: true };
				}
				steps = 0;
				const intr = doesInlineHtmlLineInterruptBounded(ctx, k, inParagraph, containers);
				if (intr.aborted) {
					return { end: -1, aborted: true };
				}
				if (intr.interrupted) {
					ctx.noHtmlCloserBeforeByTag.set(
						"<!--",
						mergeNegativeMark(ctx.noHtmlCloserBeforeByTag.get("<!--"), openPos + 4, k)
					);
					return { end: -1, aborted: false };
				}
			}
		}
		k += 1;
	}

	if (k < n) {
		budget.charge("sourceText", steps);
		budget.charge("grammarState", 1);
		return { end: -1, aborted: true };
	}
	if (!budget.charge("sourceText", steps) || !budget.charge("grammarState", steps)) {
		return { end: -1, aborted: true };
	}
	if (!isBlockComment) {
		ctx.noHtmlCloserBeforeByTag.set(
			"<!--",
			mergeNegativeMark(ctx.noHtmlCloserBeforeByTag.get("<!--"), openPos + 4, n)
		);
	}
	return { end: isBlockComment ? n : -1, aborted: false };
}

function findExcludedHtmlTagRangeEnd(
	ctx: ScanContext,
	openPos: number,
	inParagraph: boolean,
	containers: readonly BlockContainer[]
): { end: number; aborted: boolean } {
	const { docText, n, budget } = ctx;
	if (docText.startsWith("<!--", openPos)) {
		return findExcludedHtmlCommentRangeEnd(ctx, openPos, inParagraph, containers);
	}
	const open = parseExcludedHtmlOpenTagBounded(ctx, openPos, inParagraph, containers);
	if (open?.aborted) {
		return { end: -1, aborted: true };
	}
	if (!open || open.selfClosing) {
		if (!budget.charge("grammarState", 1)) {
			return { end: -1, aborted: true };
		}
		return { end: -1, aborted: false };
	}

	const allowInterrupt = isType1HtmlBlockTag(open.tag);
	const tagKey = `${open.tag}:${allowInterrupt ? "t1" : inParagraph ? "p" : "l"}`;
	const cachedStop = ctx.noHtmlCloserBeforeByTag.get(tagKey);
	if (isInsideNegativeMark(cachedStop, open.end)) {
		if (!budget.charge("grammarState", 1)) {
			return { end: -1, aborted: true };
		}
		return { end: allowInterrupt ? n : -1, aborted: false };
	}

	const allowNesting = open.tag === "code" || open.tag === "pre";
	const maxSteps = Math.max(0, Math.floor(budget.availableNormalUnits() / 2));
	const limit = Math.min(n, open.end + maxSteps);
	let k = open.end;
	let depth = 1;
	let steps = 0;
	let sawAnyCloseTag = false;

	while (k < limit) {
		const ch = docText[k];
		steps += 1;
		if (ch === "\n") {
			if (!allowInterrupt) {
				if (!budget.charge("sourceText", steps) || !budget.charge("grammarState", steps)) {
					return { end: -1, aborted: true };
				}
				steps = 0;
				const intr = doesInlineHtmlLineInterruptBounded(ctx, k, inParagraph, containers);
				if (intr.aborted) {
					return { end: -1, aborted: true };
				}
				if (intr.interrupted) {
					if (!sawAnyCloseTag) {
						ctx.noHtmlCloserBeforeByTag.set(
							tagKey,
							mergeNegativeMark(ctx.noHtmlCloserBeforeByTag.get(tagKey), open.end, k)
						);
					}
					return { end: -1, aborted: false };
				}
			}
			k += 1;
			continue;
		}
		if (ch === "<") {
			if (steps > 0 && (!budget.charge("sourceText", steps) || !budget.charge("grammarState", steps))) {
				return { end: -1, aborted: true };
			}
			steps = 0;
			const closeRes = parseExcludedHtmlCloseTagBounded(
				ctx,
				k,
				open.tag,
				allowInterrupt,
				inParagraph,
				containers
			);
			if (closeRes.aborted) {
				return { end: -1, aborted: true };
			}
			if (closeRes.end !== -1) {
				sawAnyCloseTag = true;
				depth -= 1;
				k = closeRes.end;
				if (depth === 0) {
					return { end: k, aborted: false };
				}
				continue;
			}
			if (allowNesting) {
				const nested = parseExcludedHtmlOpenTagBounded(
					ctx,
					k,
					inParagraph,
					containers,
					open.tag
				);
				if (nested?.aborted) {
					return { end: -1, aborted: true };
				}
				if (nested && !nested.selfClosing) {
					depth += 1;
					k = nested.end;
					continue;
				}
			}
		}
		k += 1;
	}

	if (k < n) {
		budget.charge("sourceText", steps);
		budget.charge("grammarState", 1);
		return { end: -1, aborted: true };
	}
	if (!budget.charge("sourceText", steps) || !budget.charge("grammarState", steps)) {
		return { end: -1, aborted: true };
	}
	if (!sawAnyCloseTag) {
		ctx.noHtmlCloserBeforeByTag.set(
			tagKey,
			mergeNegativeMark(ctx.noHtmlCloserBeforeByTag.get(tagKey), open.end, n)
		);
	}
	// SC-05 / BM-05 / BM-06: Unclosed Type 1 raw HTML (<pre>, <script>, <style>, <textarea>)
	// never prematurely terminates on container dedent and conservatively suppresses through EOF.
	return { end: allowInterrupt ? n : -1, aborted: false };
}

function scanInlineCodeSpanBounded(
	ctx: ScanContext,
	startPos: number,
	inParagraph: boolean,
	containers: readonly BlockContainer[]
): { tickEnd: number; closeEnd: number; aborted: boolean } {
	const { docText, n, budget } = ctx;
	const availOpen = Math.max(0, Math.floor(budget.availableNormalUnits() / 2));
	const openLimit = Math.min(n, startPos + availOpen);
	let tickEnd = startPos;
	while (tickEnd < openLimit && docText[tickEnd] === "`") {
		tickEnd++;
	}
	const tickCount = tickEnd - startPos;
	if (tickCount > 0 && (!budget.charge("grammarState", tickCount) || !budget.charge("sourceText", tickCount))) {
		return { tickEnd, closeEnd: -1, aborted: true };
	}
	if (tickEnd >= openLimit && tickEnd < n && docText[tickEnd] === "`") {
		budget.markExhausted();
		return { tickEnd, closeEnd: -1, aborted: true };
	}

	const cached = ctx.noCodeCloserBeforeByLen.get(tickCount);
	if (cached !== undefined && cached.inParagraph === inParagraph && isInsideNegativeMark(cached, tickEnd)) {
		if (!budget.charge("grammarState", 1)) {
			return { tickEnd, closeEnd: -1, aborted: true };
		}
		return { tickEnd, closeEnd: -1, aborted: false };
	}

	const maxSteps = Math.max(0, Math.floor((budget.availableNormalUnits() - 2) / 2));
	const limit = Math.min(n, tickEnd + maxSteps);
	let k = tickEnd;
	let closeEnd = -1;
	let steps = 0;

	while (k < limit) {
		steps += 1;
		if (docText[k] === "\n") {
			if (!inParagraph) {
				break;
			}
			const nextStart = k + 1;
			if (nextStart >= n) {
				break;
			}
			if (!budget.charge("sourceText", steps) || !budget.charge("grammarState", steps)) {
				return { tickEnd, closeEnd: -1, aborted: true };
			}
			steps = 0;
			const intr = doesLineInterruptParagraphAtNewlineBounded(ctx, nextStart, containers);
			if (intr.aborted) {
				return { tickEnd, closeEnd: -1, aborted: true };
			}
			if (intr.interrupted) {
				break;
			}
			k++;
			continue;
		}
		if (docText[k] === "`") {
			let runEnd = k;
			while (runEnd < limit && docText[runEnd] === "`") {
				runEnd++;
			}
			steps += Math.max(0, runEnd - k - 1);
			if (runEnd >= limit && runEnd < n && docText[runEnd] === "`") {
				budget.charge("sourceText", steps);
				budget.charge("grammarState", 1);
				budget.markExhausted();
				return { tickEnd, closeEnd: -1, aborted: true };
			}
			if (runEnd - k === tickCount) {
				closeEnd = runEnd;
				break;
			}
			k = runEnd;
			continue;
		}
		k++;
	}

	if (closeEnd === -1 && k >= limit && k < n) {
		budget.charge("sourceText", steps);
		budget.charge("grammarState", 1);
		return { tickEnd, closeEnd: -1, aborted: true };
	}
	if (!budget.charge("sourceText", steps) || !budget.charge("grammarState", steps)) {
		return { tickEnd, closeEnd: -1, aborted: true };
	}
	if (closeEnd === -1) {
		const prev = ctx.noCodeCloserBeforeByLen.get(tickCount);
		const merged =
			prev && prev.inParagraph === inParagraph
				? mergeNegativeMark(prev, tickEnd, k)
				: { minPos: tickEnd, stopPos: k };
		ctx.noCodeCloserBeforeByLen.set(tickCount, { ...merged, inParagraph });
	}
	return { tickEnd, closeEnd, aborted: false };
}

function isInlineMathStartAfterDollar(nextCh: string): boolean {
	return nextCh !== "" && /[A-Za-z0-9\\({[]/.test(nextCh);
}

function isCurrencyDollarOpener(docText: string, dollarPos: number): boolean {
	const tail = docText.slice(dollarPos + 1, Math.min(docText.length, dollarPos + 32));
	return /^\d+(?:[.,]\d+)*(?:[,.;:!?)\]}"'\r\n]|$|[ \t]+(?![+\-*/=^_<>{}[\]()\\|%0-9]))/.test(
		tail
	);
}

function isPositionBackslashEscaped(docText: string, pos: number): boolean {
	let backslashes = 0;
	let p = pos - 1;
	while (p >= 0 && docText[p] === "\\") {
		backslashes += 1;
		p -= 1;
	}
	return backslashes % 2 === 1;
}

function isPositionBackslashEscapedBounded(
	ctx: ScanContext,
	pos: number
): { escaped: boolean; aborted: boolean } {
	const { docText, budget } = ctx;
	let backslashes = 0;
	let p = pos - 1;
	const avail = Math.max(0, Math.floor(budget.availableNormalUnits() / 2));
	const stopMin = Math.max(-1, p - avail);
	let steps = 0;
	while (p > stopMin && docText[p] === "\\") {
		backslashes += 1;
		steps += 1;
		p -= 1;
	}
	if (!budget.charge("sourceText", Math.max(1, steps)) || !budget.charge("grammarState", Math.max(1, steps))) {
		return { escaped: false, aborted: true };
	}
	if (p >= 0 && docText[p] === "\\") {
		budget.markExhausted();
		return { escaped: false, aborted: true };
	}
	return { escaped: backslashes % 2 === 1, aborted: false };
}

type InlineMathResolution =
	| { kind: "none" }
	| { kind: "aborted" }
	| { kind: "definite"; closeEnd: number }
	| {
			kind: "ambiguous";
			mathEnd: number;
			codeStart: number;
			codeEnd: number;
			quickFixDollarOffset?: number;
	  };

type DisplayMathResolution =
	| { kind: "none" }
	| { kind: "aborted" }
	| { kind: "definite"; closeEnd: number }
	| {
			kind: "ambiguous";
			mathEnd: number;
			codeStart: number;
			codeEnd: number;
	  }
	| { kind: "conservative-suppress"; suppressEnd: number };

function isValidInlineMathCloserAtBounded(
	ctx: ScanContext,
	dollarPos: number,
	currencyOpener: boolean,
	inParagraph: boolean,
	containers: readonly BlockContainer[],
	allowCurrencyLookahead: boolean
): { valid: boolean; aborted: boolean } {
	const { docText, n, budget } = ctx;
	if (!budget.charge("grammarState", 1)) {
		return { valid: false, aborted: true };
	}
	if (dollarPos + 1 < n && docText[dollarPos + 1] === "$") {
		return { valid: false, aborted: false };
	}
	const prevCh = docText[dollarPos - 1];
	const nextCh = dollarPos + 1 < n ? docText[dollarPos + 1] : "";
	const nextIsDigit = nextCh >= "0" && nextCh <= "9";
	if (isWhitespace(prevCh) || nextIsDigit) {
		return { valid: false, aborted: false };
	}
	if (!currencyOpener || !allowCurrencyLookahead) {
		return { valid: !currencyOpener || !isInlineMathStartAfterDollar(nextCh), aborted: false };
	}
	if (!isInlineMathStartAfterDollar(nextCh)) {
		return { valid: true, aborted: false };
	}
	const look = resolveInlineMathBounded(ctx, dollarPos, inParagraph, containers, false, 1);
	if (look.kind === "aborted") {
		return { valid: false, aborted: true };
	}
	return { valid: look.kind !== "definite", aborted: false };
}

function isPartnerSupersededLocallyBounded(
	ctx: ScanContext,
	mCloseEnd: number,
	partnerStart: number,
	tickCount: number,
	inParagraph: boolean,
	containers: readonly BlockContainer[],
	arbitrationDepth: number,
	lineStartHint?: number
): { superseded: boolean; aborted: boolean } {
	const { docText, n, budget } = ctx;
	if (partnerStart <= mCloseEnd) return { superseded: false, aborted: false };

	if (!budget.charge("grammarState", 2)) {
		return { superseded: false, aborted: true };
	}
	const esc = isPositionBackslashEscapedBounded(ctx, partnerStart);
	if (esc.aborted) {
		return { superseded: false, aborted: true };
	}
	if (esc.escaped) {
		return { superseded: true, aborted: false };
	}

	// (2A) Independent downstream code span at partnerStart
	const afterPartner = partnerStart + tickCount;
	if (afterPartner < n && !isWhitespace(docText[afterPartner])) {
		const downCode = scanInlineCodeSpanBounded(ctx, partnerStart, inParagraph, containers);
		if (downCode.aborted) return { superseded: false, aborted: true };
		if (downCode.closeEnd !== -1) {
			return { superseded: true, aborted: false };
		}
	}

	// (2B) Bounded depth-1 check: downstream independent math opener owns partnerStart
	if (arbitrationDepth === 0) {
		let p = mCloseEnd;
		while (p < partnerStart) {
			if (!budget.charge("grammarState", 1)) {
				return { superseded: false, aborted: true };
			}
			if (docText[p] === "\\" && p + 1 < partnerStart) {
				p += 2;
				continue;
			}
			if (docText[p] === "$") {
				if (p + 1 < partnerStart && docText[p + 1] === "$") {
					const disp = resolveDisplayMathBounded(ctx, p, inParagraph, containers, 1, lineStartHint);
					if (disp.kind === "aborted") return { superseded: false, aborted: true };
					if (disp.kind === "definite" && disp.closeEnd > partnerStart) {
						return { superseded: true, aborted: false };
					}
					if (disp.kind === "definite" && disp.closeEnd > p) {
						p = disp.closeEnd;
						continue;
					}
					p += 2;
					continue;
				}
				const inl = resolveInlineMathBounded(ctx, p, inParagraph, containers, true, 1);
				if (inl.kind === "aborted") return { superseded: false, aborted: true };
				if (inl.kind === "definite" && inl.closeEnd > partnerStart) {
					return { superseded: true, aborted: false };
				}
				if (inl.kind === "definite" && inl.closeEnd > p) {
					p = inl.closeEnd;
					continue;
				}
			}
			p += 1;
		}
	}

	return { superseded: false, aborted: false };
}

function resolveInlineMathBounded(
	ctx: ScanContext,
	openPos: number,
	inParagraph: boolean,
	containers: readonly BlockContainer[],
	allowCurrencyLookahead: boolean,
	arbitrationDepth: number
): InlineMathResolution {
	const { docText, n, budget } = ctx;
	if (openPos + 1 >= n || isWhitespace(docText[openPos + 1]) || docText[openPos + 1] === "$") {
		return { kind: "none" };
	}
	if (isInsideNegativeMark(ctx.noSingleDollarLineEnd, openPos + 1)) {
		if (!budget.charge("grammarState", 1)) return { kind: "aborted" };
		return { kind: "none" };
	}

	const initCost = allowCurrencyLookahead ? Math.min(34, n - openPos + 2) : 2;
	if (!budget.charge("grammarState", initCost)) {
		return { kind: "aborted" };
	}
	const currencyOpener = allowCurrencyLookahead && isCurrencyDollarOpener(docText, openPos);
	const maxSteps = Math.max(0, Math.floor((budget.availableNormalUnits() - 4) / 2));
	const limit = Math.min(n, openPos + 1 + maxSteps);
	let k = openPos + 1;
	let steps = 0;
	let sawAnyDollarOnLine = false;

	while (k < limit && docText[k] !== "\n" && docText[k] !== "\r") {
		if (docText[k] === "\\") {
			if (k + 1 < n) {
				steps += 2;
				k += 2;
			} else {
				steps += 1;
				k += 1;
			}
			continue;
		}
		steps += 1;
		if (docText[k] === "`") {
			if (!budget.charge("sourceText", steps) || !budget.charge("grammarState", steps)) {
				return { kind: "aborted" };
			}
			steps = 0;
			const codeRes = scanInlineCodeSpanBounded(ctx, k, inParagraph, containers);
			if (codeRes.aborted) return { kind: "aborted" };
			const { tickEnd, closeEnd: codeEnd } = codeRes;
			if (codeEnd !== -1) {
				const nlCheck = findNewlineInRangeBounded(ctx, k, codeEnd);
				if (nlCheck.aborted) return { kind: "aborted" };
				const nl = nlCheck.nlPos;
				const innerLimit = nl !== -1 && nl < codeEnd ? nl : codeEnd;
				if (!currencyOpener) {
					const tickCount = tickEnd - k;
					const partnerStart = codeEnd - tickCount;
					const innerAvail = Math.max(0, Math.floor((budget.availableNormalUnits() - 4) / 2));
					if (innerLimit - tickEnd > innerAvail) {
						budget.charge("sourceText", innerAvail);
						budget.markExhausted();
						return { kind: "aborted" };
					}
					let m = tickEnd;
					let innerSteps = 0;
					while (m < innerLimit) {
						if (docText[m] === "\\") {
							if (m + 1 < innerLimit) {
								innerSteps += 2;
								m += 2;
							} else {
								innerSteps += 1;
								m += 1;
							}
							continue;
						}
						innerSteps += 1;
						if (docText[m] === "$") {
							sawAnyDollarOnLine = true;
							if (!budget.charge("sourceText", innerSteps) || !budget.charge("grammarState", innerSteps)) {
								return { kind: "aborted" };
							}
							innerSteps = 0;
							if (m + 1 < n && docText[m + 1] === "$") {
								break;
							}
							const closerCheck =
								m > tickEnd
									? isValidInlineMathCloserAtBounded(
											ctx,
											m,
											false,
											inParagraph,
											containers,
											allowCurrencyLookahead
										)
									: { valid: false, aborted: false };
							if (closerCheck.aborted) return { kind: "aborted" };
							if (m > tickEnd && closerCheck.valid) {
								const mCloseEnd = m + 1;
								const sup = isPartnerSupersededLocallyBounded(
									ctx,
									mCloseEnd,
									partnerStart,
									tickCount,
									inParagraph,
									containers,
									arbitrationDepth
								);
								if (sup.aborted) return { kind: "aborted" };
								if (sup.superseded) {
									return { kind: "definite", closeEnd: mCloseEnd };
								}
								if (
									arbitrationDepth === 0 &&
									!isInlineMathStartAfterDollar(docText[m + 1] ?? "")
								) {
									const escOpen = isPositionBackslashEscapedBounded(ctx, openPos);
									if (escOpen.aborted) return { kind: "aborted" };
									const isLiteralDollarQuickFix =
										partnerStart === mCloseEnd && !escOpen.escaped;
									return {
										kind: "ambiguous",
										mathEnd: mCloseEnd,
										codeStart: k,
										codeEnd,
										quickFixDollarOffset: isLiteralDollarQuickFix
											? openPos
											: undefined
									};
								}
							}
							break;
						}
						m += 1;
					}
					if (!budget.charge("sourceText", innerSteps) || !budget.charge("grammarState", innerSteps)) {
						return { kind: "aborted" };
					}
				}
				if (nl !== -1 && nl < codeEnd) {
					return { kind: "none" };
				}
				k = codeEnd;
				continue;
			}
			k = tickEnd;
			continue;
		}
		if (docText[k] === "<") {
			if (!budget.charge("sourceText", steps) || !budget.charge("grammarState", steps)) {
				return { kind: "aborted" };
			}
			steps = 0;
			const htmlRes = findExcludedHtmlTagRangeEnd(ctx, k, inParagraph, containers);
			if (htmlRes.aborted) return { kind: "aborted" };
			if (htmlRes.end !== -1) {
				const nlHtml = findNewlineInRangeBounded(ctx, k, htmlRes.end);
				if (nlHtml.aborted) return { kind: "aborted" };
				if (nlHtml.nlPos !== -1 && nlHtml.nlPos < htmlRes.end) {
					return { kind: "none" };
				}
				k = htmlRes.end;
				continue;
			}
		}
		if (docText[k] === "$") {
			sawAnyDollarOnLine = true;
			if (!budget.charge("sourceText", steps) || !budget.charge("grammarState", steps)) {
				return { kind: "aborted" };
			}
			steps = 0;
			const closer = isValidInlineMathCloserAtBounded(
				ctx,
				k,
				currencyOpener,
				inParagraph,
				containers,
				allowCurrencyLookahead
			);
			if (closer.aborted) return { kind: "aborted" };
			return closer.valid ? { kind: "definite", closeEnd: k + 1 } : { kind: "none" };
		}
		k += 1;
	}

	if (k >= limit && k < n && docText[k] !== "\n" && docText[k] !== "\r") {
		budget.charge("sourceText", steps);
		budget.charge("grammarState", 1);
		return { kind: "aborted" };
	}
	if (!budget.charge("sourceText", steps) || !budget.charge("grammarState", steps)) {
		return { kind: "aborted" };
	}
	if (!sawAnyDollarOnLine && k <= n) {
		ctx.noSingleDollarLineEnd = mergeNegativeMark(ctx.noSingleDollarLineEnd, openPos + 1, k);
	}
	return { kind: "none" };
}

function checkMidlineCrossBlankDisplayMathEnd(
	ctx: ScanContext,
	openPos: number,
	containers: readonly BlockContainer[]
): { closeEnd: number; aborted: boolean } {
	const { docText, n, budget } = ctx;
	if (isInsideNegativeMark(ctx.noStandaloneDoubleDollarBefore, openPos + 2)) {
		if (!budget.charge("grammarState", 1)) return { closeEnd: -1, aborted: true };
		return { closeEnd: -1, aborted: false };
	}

	let pos = openPos + 2;
	let sawBlank = false;
	let fenceChar: "`" | "~" | null = null;
	let fenceLen = 0;

	while (pos < n) {
		const lineLookup = findLineEndBounded(docText, pos, n, budget, "sourceText");
		if (lineLookup.aborted) {
			return { closeEnd: -1, aborted: true };
		}
		const lineEnd = lineLookup.lineEnd;
		const lineCost = Math.min(n - pos, lineEnd - pos + 1);
		if (!budget.charge("grammarState", lineCost + containers.length + 2)) {
			return { closeEnd: -1, aborted: true };
		}

		const lineMatch = matchExistingContainers(docText, pos, lineEnd, containers);
		if (lineMatch.matchedCount < containers.length) {
			break;
		}
		if (lineMatch.isBlank) {
			sawBlank = true;
		} else {
			const after = peekIndentColumns(docText, lineMatch.cursor, lineEnd);
			if (fenceChar !== null) {
				let cEnd = after.pos;
				while (cEnd < lineEnd && docText[cEnd] === fenceChar) cEnd++;
				if (
					after.cols <= 3 &&
					cEnd - after.pos >= fenceLen &&
					isRestBlank(docText, cEnd, lineEnd)
				) {
					fenceChar = null;
					fenceLen = 0;
				}
			} else {
				const opener = parseFenceOpener(docText, after.pos, lineEnd, after.cols);
				if (opener) {
					fenceChar = opener.fenceChar;
					fenceLen = opener.fenceLen;
				} else if (
					sawBlank &&
					after.cols <= 3 &&
					after.pos + 2 <= lineEnd &&
					docText[after.pos] === "$" &&
					docText[after.pos + 1] === "$" &&
					isRestBlank(docText, after.pos + 2, lineEnd)
				) {
					return { closeEnd: after.pos + 2, aborted: false };
				}
			}
		}

		pos = lineEnd < n ? lineEnd + 1 : n;
	}

	if (fenceChar === null) {
		ctx.noStandaloneDoubleDollarBefore = mergeNegativeMark(
			ctx.noStandaloneDoubleDollarBefore,
			openPos + 2,
			pos
		);
	}
	return { closeEnd: -1, aborted: false };
}

function resolveDisplayMathBounded(
	ctx: ScanContext,
	openPos: number,
	inParagraph: boolean,
	containers: readonly BlockContainer[],
	arbitrationDepth: number,
	lineStartHint?: number
): DisplayMathResolution {
	const { docText, n, budget } = ctx;
	if (!budget.charge("grammarState", 2)) {
		return { kind: "aborted" };
	}

	const lsInfo = checkIsLineStartWithContainersBounded(ctx, openPos, containers, lineStartHint);
	if (lsInfo.aborted) return { kind: "aborted" };
	const curLineStart = lsInfo.lineStart;
	const isLineStartMathOpener = lsInfo.isLineStart;
	let isStandaloneMathOpener = false;
	if (isLineStartMathOpener) {
		const blankRes = isRestBlankUntilNewlineOrEofBounded(ctx, openPos + 2);
		if (blankRes.aborted) return { kind: "aborted" };
		isStandaloneMathOpener = blankRes.blank;
	}
	const isWeakMidLineDoubleDollar =
		!isLineStartMathOpener && openPos + 2 < n && isWhitespace(docText[openPos + 2]);

	if (!isStandaloneMathOpener && isInsideNegativeMark(ctx.noDoubleDollarBefore, openPos + 2)) {
		if (arbitrationDepth === 0 && !isLineStartMathOpener) {
			const bm08 = checkMidlineCrossBlankDisplayMathEnd(ctx, openPos, containers);
			if (bm08.aborted) return { kind: "aborted" };
			if (bm08.closeEnd !== -1) {
				return { kind: "conservative-suppress", suppressEnd: bm08.closeEnd };
			}
		}
		return { kind: "none" };
	}

	const checkDisplayLineBreak = (
		nlPos: number,
		sawBlank: boolean
	): { ok: boolean; sawBlank: boolean; stoppedAtBlank?: boolean; aborted?: boolean } => {
		if (!isLineStartMathOpener && !inParagraph) {
			return { ok: false, sawBlank };
		}
		const nextStart = nlPos + 1;
		if (nextStart >= n) {
			return { ok: false, sawBlank };
		}
		if (isLineStartMathOpener) {
			const avail = Math.max(0, Math.floor(budget.availableNormalUnits() / 2));
			if (avail < containers.length + 20) {
				budget.charge("grammarState", 1);
				budget.markExhausted();
				return { ok: false, sawBlank, aborted: true };
			}
			const nextLookup = findLineEndBounded(docText, nextStart, n, budget, "sourceText");
			if (nextLookup.aborted) {
				return { ok: false, sawBlank, aborted: true };
			}
			const nextEnd = nextLookup.lineEnd;
			if (!budget.charge("grammarState", (nextEnd - nextStart) + containers.length + 4)) {
				return { ok: false, sawBlank, aborted: true };
			}
			const nextMatch = matchExistingContainers(docText, nextStart, nextEnd, containers);
			if (nextMatch.matchedCount < containers.length) {
				return { ok: false, sawBlank };
			}
			const nextSawBlank = sawBlank || nextMatch.isBlank;
			// SC-01 / SC-03 / SC-04: Standalone `$$` does NOT abort on blank line + fence/HTML.
			if (!isStandaloneMathOpener && nextSawBlank) {
				const afterContainers = peekIndentColumns(docText, nextMatch.cursor, nextEnd);
				if (
					afterContainers.cols <= 3 &&
					(parseFenceOpener(docText, afterContainers.pos, nextEnd, afterContainers.cols) !== null ||
						RAW_HTML_BLOCK_OPEN_RE.test(
							docText.slice(afterContainers.pos, Math.min(nextEnd, afterContainers.pos + 16))
						))
				) {
					return { ok: false, sawBlank: nextSawBlank };
				}
			}
			return { ok: true, sawBlank: nextSawBlank };
		}
		const intr = doesLineInterruptParagraphAtNewlineBounded(ctx, nextStart, containers);
		if (intr.aborted) {
			return { ok: false, sawBlank, aborted: true };
		}
		return {
			ok: !intr.interrupted,
			sawBlank,
			stoppedAtBlank: intr.interrupted
		};
	};

	const isValidDisplayCloser = (
		dollarPos: number,
		dollarLineStart: number,
		sawBlank: boolean
	): { valid: boolean; aborted: boolean } => {
		if (!isStandaloneMathOpener && !sawBlank) {
			return { valid: true, aborted: false };
		}
		const blankTail = isRestBlankUntilNewlineOrEofBounded(ctx, dollarPos + 2);
		if (blankTail.aborted) {
			return { valid: false, aborted: true };
		}
		if (!blankTail.blank) {
			return { valid: false, aborted: false };
		}
		if (sawBlank) {
			const prefixLen = Math.max(1, dollarPos - dollarLineStart);
			if (!budget.charge("grammarState", prefixLen + containers.length + 2)) {
				return { valid: false, aborted: true };
			}
			const closeMatch = matchExistingContainers(docText, dollarLineStart, dollarPos, containers);
			return {
				valid:
					closeMatch.matchedCount === containers.length &&
					isRestBlank(docText, closeMatch.cursor.pos, dollarPos),
				aborted: false
			};
		}
		return { valid: true, aborted: false };
	};

	const maxSteps = Math.max(0, Math.floor((budget.availableNormalUnits() - 4) / 2));
	const limit = Math.min(n, openPos + 2 + maxSteps);
	let k = openPos + 2;
	let currentLineStart = curLineStart;
	let sawBlankLine = false;
	let sawAnyDoubleDollar = false;
	let abortedByContainer = false;
	let abortedAtBlank = false;
	let steps = 0;

	while (k < limit) {
		if (docText[k] === "\\") {
			if (k + 1 < n) {
				steps += 2;
				k += 2;
			} else {
				steps += 1;
				k += 1;
			}
			continue;
		}
		steps += 1;
		if (!isStandaloneMathOpener && docText[k] === "`") {
			if (!budget.charge("sourceText", steps) || !budget.charge("grammarState", steps)) {
				return { kind: "aborted" };
			}
			steps = 0;
			const codeRes = scanInlineCodeSpanBounded(ctx, k, inParagraph, containers);
			if (codeRes.aborted) return { kind: "aborted" };
			const { tickEnd, closeEnd: codeEnd } = codeRes;
			if (codeEnd !== -1) {
				const tickCount = tickEnd - k;
				const partnerStart = codeEnd - tickCount;
				{
					const innerAvail = Math.max(0, Math.floor((budget.availableNormalUnits() - 4) / 2));
					if (codeEnd - tickEnd > innerAvail) {
						budget.charge("sourceText", innerAvail);
						budget.markExhausted();
						return { kind: "aborted" };
					}
					let m = tickEnd;
					let innerSawBlank = sawBlankLine;
					let innerLineStart = currentLineStart;
					let innerSteps = 0;
					while (m < codeEnd) {
						if (docText[m] === "\\") {
							if (m + 1 < codeEnd) {
								innerSteps += 2;
								m += 2;
							} else {
								innerSteps += 1;
								m += 1;
							}
							continue;
						}
						innerSteps += 1;
						if (docText[m] === "\n") {
							if (!budget.charge("sourceText", innerSteps) || !budget.charge("grammarState", innerSteps)) {
								return { kind: "aborted" };
							}
							innerSteps = 0;
							const br = checkDisplayLineBreak(m, innerSawBlank);
							if (br.aborted) return { kind: "aborted" };
							if (!br.ok) break;
							innerSawBlank = br.sawBlank;
							innerLineStart = m + 1;
							m += 1;
							continue;
						}
						if (docText[m] === "$" && m + 1 < codeEnd && docText[m + 1] === "$") {
							sawAnyDoubleDollar = true;
							if (!budget.charge("sourceText", innerSteps) || !budget.charge("grammarState", innerSteps)) {
								return { kind: "aborted" };
							}
							innerSteps = 0;
							if (m > tickEnd) {
								const vc = isValidDisplayCloser(m, innerLineStart, innerSawBlank);
								if (vc.aborted) return { kind: "aborted" };
								if (vc.valid) {
									const mCloseEnd = m + 2;
									const sup = isPartnerSupersededLocallyBounded(
										ctx,
										mCloseEnd,
										partnerStart,
										tickCount,
										inParagraph,
										containers,
										arbitrationDepth,
										innerLineStart
									);
									if (sup.aborted) return { kind: "aborted" };
									if (sup.superseded) {
										return { kind: "definite", closeEnd: mCloseEnd };
									}
									if (arbitrationDepth === 0) {
										return {
											kind: "ambiguous",
											mathEnd: mCloseEnd,
											codeStart: k,
											codeEnd
										};
									}
								}
							}
							m += 2;
							continue;
						}
						m += 1;
					}
					if (!budget.charge("sourceText", innerSteps) || !budget.charge("grammarState", innerSteps)) {
						return { kind: "aborted" };
					}
				}
				// Recompute currentLineStart if codeEnd jumped across `\n`
				const nlInSpan = findNewlineInRangeBounded(ctx, k, codeEnd);
				if (nlInSpan.aborted) return { kind: "aborted" };
				if (nlInSpan.nlPos !== -1) {
					const endLs = findLineStartBounded(ctx, codeEnd);
					if (endLs.aborted) return { kind: "aborted" };
					currentLineStart = endLs.lineStart;
				}
				k = codeEnd;
				continue;
			}
			k = tickEnd;
			continue;
		}
		if (!isStandaloneMathOpener && docText[k] === "<") {
			if (!budget.charge("sourceText", steps) || !budget.charge("grammarState", steps)) {
				return { kind: "aborted" };
			}
			steps = 0;
			const htmlRes = findExcludedHtmlTagRangeEnd(ctx, k, inParagraph, containers);
			if (htmlRes.aborted) return { kind: "aborted" };
			if (htmlRes.end !== -1) {
				const afterTagName = k + 5 < n ? docText[k + 5] : "";
				const isInlineCodeHtml =
					k + 5 < n &&
					docText.slice(k + 1, k + 5).toLowerCase() === "code" &&
					(isWhitespace(afterTagName) || afterTagName === ">" || afterTagName === "/");
				if (isInlineCodeHtml) {
					const nlInHtml = findNewlineInRangeBounded(ctx, k, htmlRes.end);
					if (nlInHtml.aborted) return { kind: "aborted" };
					if (nlInHtml.nlPos !== -1) {
						const endLs = findLineStartBounded(ctx, htmlRes.end);
						if (endLs.aborted) return { kind: "aborted" };
						currentLineStart = endLs.lineStart;
					}
					k = htmlRes.end;
					continue;
				}
				break;
			}
		}
		if (docText[k] === "\n") {
			if (!budget.charge("sourceText", steps) || !budget.charge("grammarState", steps)) {
				return { kind: "aborted" };
			}
			steps = 0;
			const br = checkDisplayLineBreak(k, sawBlankLine);
			if (br.aborted) return { kind: "aborted" };
			if (!br.ok) {
				abortedByContainer = isLineStartMathOpener;
				abortedAtBlank = Boolean(br.stoppedAtBlank);
				break;
			}
			sawBlankLine = br.sawBlank;
			currentLineStart = k + 1;
			k += 1;
			continue;
		}
		if (docText[k] === "$" && k + 1 < n && docText[k + 1] === "$") {
			sawAnyDoubleDollar = true;
			if (!budget.charge("sourceText", steps) || !budget.charge("grammarState", steps)) {
				return { kind: "aborted" };
			}
			steps = 0;
			const vc = isValidDisplayCloser(k, currentLineStart, sawBlankLine);
			if (vc.aborted) return { kind: "aborted" };
			if (vc.valid) {
				return { kind: "definite", closeEnd: k + 2 };
			}
			k += 2;
			continue;
		}
		k += 1;
	}

	if (k >= limit && k < n) {
		budget.charge("sourceText", steps);
		budget.charge("grammarState", 1);
		return { kind: "aborted" };
	}
	if (!budget.charge("sourceText", steps) || !budget.charge("grammarState", steps)) {
		return { kind: "aborted" };
	}
	if (!sawAnyDoubleDollar) {
		ctx.noDoubleDollarBefore = mergeNegativeMark(ctx.noDoubleDollarBefore, openPos + 2, k);
	}
	// SC-01 / BM-03 / SC-03: Unclosed standalone `$$` extends math through EOF when still active at EOF.
	if (isStandaloneMathOpener && !abortedByContainer) {
		return { kind: "definite", closeEnd: n };
	}
	// BM-08: Mid-line `$$` crossing blank line followed by a standalone closing `$$` -> Conservative Wins suppression.
	if (arbitrationDepth === 0 && !isLineStartMathOpener && (abortedAtBlank || k === n)) {
		const bm08 = checkMidlineCrossBlankDisplayMathEnd(ctx, openPos, containers);
		if (bm08.aborted) return { kind: "aborted" };
		if (bm08.closeEnd !== -1) {
			return { kind: "conservative-suppress", suppressEnd: bm08.closeEnd };
		}
	}
	return { kind: "none" };
}

function findLineEndBounded(
	text: string,
	start: number,
	limit: number,
	budget: WorkBudget,
	category: WorkCategory
): { lineEnd: number; aborted: boolean } {
	const avail = budget.availableNormalUnits();
	if (avail <= 0) {
		budget.charge(category, 1);
		return { lineEnd: -1, aborted: true };
	}
	if (limit === text.length && avail >= limit - start) {
		let nl = text.indexOf("\n", start);
		if (nl === -1 || nl > limit) nl = limit;
		const cost = nl - start + 1;
		if (!budget.charge(category, cost)) {
			return { lineEnd: -1, aborted: true };
		}
		return { lineEnd: nl, aborted: false };
	}
	const end = Math.min(limit, start + avail);
	let p = start;
	let steps = 0;
	while (p < end) {
		steps += 1;
		if (text[p] === "\n") {
			if (!budget.charge(category, steps)) {
				return { lineEnd: -1, aborted: true };
			}
			return { lineEnd: p, aborted: false };
		}
		p += 1;
	}
	budget.charge(category, steps);
	if (p < limit) {
		budget.charge(category, 1);
		return { lineEnd: -1, aborted: true };
	}
	return { lineEnd: limit, aborted: false };
}

function insertSortedRange<T extends { from: number; to: number }>(
	list: T[],
	item: T,
	budget: WorkBudget
): boolean {
	if (!budget.charge("rangesTokens", 2)) return false;
	const origLen = list.length;
	let insertAt = origLen;
	while (insertAt > 0) {
		const prev = list[insertAt - 1];
		if (prev.from < item.from || (prev.from === item.from && prev.to <= item.to)) {
			break;
		}
		if (!budget.charge("rangesTokens", 1)) return false;
		insertAt -= 1;
	}
	if (insertAt === origLen) {
		list.push(item);
	} else {
		list.splice(insertAt, 0, item);
	}
	return true;
}

function mergeTwoSortedRanges(
	a: readonly { from: number; to: number }[],
	b: readonly { from: number; to: number }[],
	budget: WorkBudget
): { merged: Array<{ from: number; to: number }>; ok: boolean } {
	const merged: Array<{ from: number; to: number }> = [];
	let ia = 0;
	let ib = 0;
	while (ia < a.length || ib < b.length) {
		if (!budget.charge("rangesTokens", 2)) return { merged, ok: false };
		let next: { from: number; to: number };
		if (ib >= b.length || (ia < a.length && (a[ia].from < b[ib].from || (a[ia].from === b[ib].from && a[ia].to <= b[ib].to)))) {
			next = a[ia++];
		} else {
			next = b[ib++];
		}
		if (next.to <= next.from) continue;
		const prev = merged[merged.length - 1];
		if (prev && next.from <= prev.to) {
			prev.to = Math.max(prev.to, next.to);
		} else {
			merged.push({ from: next.from, to: next.to });
		}
	}
	return { merged, ok: true };
}

function scanDisjointUnsafeIds(
	rawDocText: string,
	merged: readonly { from: number; to: number }[],
	budget: WorkBudget,
	uncertainArrowIds: Set<string>
): boolean {
	for (const span of merged) {
		const spanEnd = Math.min(rawDocText.length, span.to);
		if (spanEnd <= span.from) continue;
		const spanLen = spanEnd - span.from;
		// Precharge slice + initial scan of spanText before slicing
		if (!budget.charge("rangesTokens", spanLen * 2)) {
			return false;
		}
		const spanText = rawDocText.slice(span.from, spanEnd);
		let pos = 0;
		while (pos < spanLen) {
			const open = spanText.indexOf("{", pos);
			if (open === -1) break;
			if (!budget.charge("rangesTokens", open - pos + 1)) {
				return false;
			}
			let lastOpen = open;
			let p = open + 1;
			const avail = budget.availableNormalUnits();
			if (avail < 10) {
				budget.charge("rangesTokens", Math.max(1, avail));
				budget.markExhausted();
				return false;
			}
			const maxSteps = Math.max(0, Math.floor((avail - 8) / 10));
			const innerCap = Math.min(spanLen, p + maxSteps);
			let steps = 0;
			let done = false;
			while (p < innerCap) {
				steps += 1;
				const ch = spanText[p];
				if (ch === "\n" || ch === "\r") {
					if (!budget.charge("rangesTokens", steps)) return false;
					pos = p + 1;
					done = true;
					break;
				}
				if (ch === "{") {
					lastOpen = p;
					p += 1;
					continue;
				}
				if (ch === "}") {
					const innerLen = p - lastOpen - 1;
					const parseCost = innerLen > 0 ? 8 * innerLen + 8 : 2;
					if (!budget.charge("rangesTokens", steps + parseCost)) return false;
					if (innerLen > 0) {
						const identifier = extractConservativeArrowIdentifier(spanText, lastOpen + 1, p);
						if (identifier) {
							uncertainArrowIds.add(identifier);
						}
					}
					pos = p + 1;
					done = true;
					break;
				}
				p += 1;
			}
			if (!done) {
				budget.charge("rangesTokens", Math.max(1, steps));
				if (p < spanLen) {
					budget.markExhausted();
					return false;
				}
				pos = spanLen;
			}
		}
	}
	return true;
}

function extractSafePlainTokensFromMasked(
	masked: string,
	rawDocText: string,
	excludedRanges: readonly ExcludedMarkdownRange[],
	suppressionRanges: readonly SuppressionRange[],
	ambiguousRanges: readonly AmbiguousRange[],
	incompleteFrom: number | null,
	budget: WorkBudget
): { tokens: DocumentArrowToken[]; ok: boolean } {
	const tokens: DocumentArrowToken[] = [];
	const mLen = masked.length;
	const limit = incompleteFrom !== null ? Math.min(mLen, incompleteFrom) : mLen;
	let pos = 0;
	let exclIdx = 0;
	let supIdx = 0;
	let ambIdx = 0;

	while (pos < limit) {
		const avail = budget.availableNormalUnits();
		if (avail <= 0) {
			budget.charge("rangesTokens", 1);
			budget.markExhausted();
			return { tokens, ok: false };
		}
		const open =
			limit === mLen && avail >= mLen - pos
				? masked.indexOf("{", pos)
				: (() => {
						const scanLimit = Math.min(limit, pos + avail);
						for (let q = pos; q < scanLimit; q++) {
							if (masked.charCodeAt(q) === 123) return q;
						}
						return -1;
					})();
		if (open === -1 || open >= limit) {
			if (!budget.charge("rangesTokens", Math.min(avail, limit - pos))) {
				return { tokens, ok: false };
			}
			if (avail < limit - pos) {
				budget.charge("rangesTokens", 1);
				budget.markExhausted();
				return { tokens, ok: false };
			}
			break;
		}
		if (!budget.charge("rangesTokens", open - pos + 1)) {
			return { tokens, ok: false };
		}
		let lastOpen = open;
		let p = open + 1;
		let steps = 0;
		let done = false;
		const innerAvail = budget.availableNormalUnits();
		if (innerAvail < 10) {
			budget.charge("rangesTokens", Math.max(1, innerAvail));
			budget.markExhausted();
			return { tokens, ok: false };
		}
		// Conservative reserve: 1 step/char + (8*tokLen + 8) for slice/compare/arrowSourceToArrowIdentifierData
		const maxSteps = Math.max(0, Math.floor((innerAvail - 8) / 10));
		const innerCap = Math.min(limit, p + maxSteps);
		while (p < innerCap) {
			steps += 1;
			const code = masked.charCodeAt(p);
			if (code === 10 || code === 13) {
				if (!budget.charge("rangesTokens", steps)) return { tokens, ok: false };
				pos = p + 1;
				done = true;
				break;
			}
			if (code === 123) {
				lastOpen = p;
				p += 1;
				continue;
			}
			if (code === 125) {
				const tokFrom = lastOpen;
				const tokTo = p + 1;
				const tokLen = tokTo - tokFrom;
				const parseCost = tokLen > 2 ? 8 * tokLen + 8 : 4;
				if (!budget.charge("rangesTokens", steps + parseCost)) {
					return { tokens, ok: false };
				}
				if (tokTo - tokFrom > 2) {
					while (exclIdx < excludedRanges.length && excludedRanges[exclIdx].to <= tokFrom) {
						exclIdx += 1;
						if (!budget.charge("rangesTokens", 1)) return { tokens, ok: false };
					}
					const inExcl =
						exclIdx < excludedRanges.length &&
						tokFrom < excludedRanges[exclIdx].to &&
						tokTo > excludedRanges[exclIdx].from;

					while (supIdx < suppressionRanges.length && suppressionRanges[supIdx].to <= tokFrom) {
						supIdx += 1;
						if (!budget.charge("rangesTokens", 1)) return { tokens, ok: false };
					}
					const inSup =
						supIdx < suppressionRanges.length &&
						tokFrom < suppressionRanges[supIdx].to &&
						tokTo > suppressionRanges[supIdx].from;

					while (ambIdx < ambiguousRanges.length && ambiguousRanges[ambIdx].to <= tokFrom) {
						ambIdx += 1;
						if (!budget.charge("rangesTokens", 1)) return { tokens, ok: false };
					}
					const inAmb =
						ambIdx < ambiguousRanges.length &&
						tokFrom < ambiguousRanges[ambIdx].to &&
						tokTo > ambiguousRanges[ambIdx].from;

					if (!inExcl && !inSup && !inAmb) {
						let matchesMasked = true;
						for (let k = tokFrom; k < tokTo; k++) {
							if (masked.charCodeAt(k) !== rawDocText.charCodeAt(k)) {
								matchesMasked = false;
								break;
							}
						}
						if (matchesMasked && extractConservativeArrowIdentifier(rawDocText, tokFrom + 1, tokTo - 1)) {
							const raw = rawDocText.slice(tokFrom, tokTo);
							const data = arrowSourceToArrowIdentifierData(raw.slice(1, -1));
							if (data.identifier && data.identifier.trim()) {
								tokens.push({ from: tokFrom, to: tokTo, raw, data });
							}
						}
					}
				}
				pos = tokTo;
				done = true;
				break;
			}
			p += 1;
		}
		if (!done) {
			budget.charge("rangesTokens", steps);
			if (p < limit) {
				budget.charge("rangesTokens", 1);
				return { tokens, ok: false };
			}
			pos = limit;
		}
	}

	return { tokens, ok: true };
}

function doesRangeOverlapSorted(
	ranges: readonly { from: number; to: number }[],
	from: number,
	to: number
): boolean {
	if (ranges.length === 0) return false;
	let lo = 0;
	let hi = ranges.length - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		const r = ranges[mid];
		if (from < r.to && to > r.from) return true;
		if (to <= r.from) {
			hi = mid - 1;
		} else {
			lo = mid + 1;
		}
	}
	for (let idx = Math.max(0, lo - 2); idx < Math.min(ranges.length, lo + 3); idx++) {
		const r = ranges[idx];
		if (from < r.to && to > r.from) return true;
	}
	return false;
}

function runBoundedMarkdownAnalysis(
	rawDocText: string,
	options?: AnalysisOptions
): DocumentAnalysisSnapshot {
	const n = rawDocText.length;
	const budget = new WorkBudget(n, options?.workBudgetOverride, options?.stageWorkCaps);

	// Phase 1: Full-document conservative lexical ID inventory (counted inside B)
	budget.setStage("inventory");
	const inventory = scanConservativeLexicalIdInventory(rawDocText, budget);
	if (!inventory.complete || budget.exhausted) {
		budget.enterTermination();
		budget.chargeTermination(Math.max(1, n > 0 ? 4 : 1));
		const metrics = budget.toMetrics();
		return {
			docLength: n,
			blockInfo: {
				lineStarts: [0],
				blockIdByLine: [1],
				excludedRanges: [],
				masked: ""
			},
			excludedRanges: [],
			ambiguousRanges: n > 0 ? [{ from: 0, to: n, reason: "analysis-incomplete" }] : [],
			suppressionRanges: n > 0 ? [{ from: 0, to: n, reason: "analysis-incomplete" }] : [],
			tokens: [],
			rawEligibleTokens: [],
			uncertainArrowIds: inventory.ids,
			lexicalIdInventory: inventory.ids,
			inventoryComplete: false,
			analysisIncomplete: true,
			incompleteFrom: 0,
			boxPairing: createEmptyBoxPairingResult(),
			diagnosticsReport: { groups: [], diagnostics: [], tokenCount: 0, work: metrics },
			work: metrics
		};
	}

	// Normalization of standalone CR (\r(?!\n) -> \n) bounded strictly by remaining budget
	budget.setStage("crNormalization");
	let docText = rawDocText;
	let maxProcessable = n;
	let crCheckTruncated = false;

	const availForCr = budget.availableNormalUnits();
	let firstCr = -1;
	if (availForCr >= n) {
		firstCr = rawDocText.indexOf("\r");
		const crScanned = firstCr === -1 ? n : firstCr + 1;
		if (!budget.charge("sourceText", crScanned)) {
			crCheckTruncated = true;
			maxProcessable = 0;
		}
	} else {
		const scanCap = availForCr;
		let steps = 0;
		for (let k = 0; k < scanCap; k++) {
			steps += 1;
			if (rawDocText[k] === "\r") {
				firstCr = k;
				break;
			}
		}
		if (!budget.charge("sourceText", steps)) {
			crCheckTruncated = true;
			maxProcessable = 0;
		} else if (firstCr === -1) {
			maxProcessable = scanCap;
			crCheckTruncated = true;
			budget.markExhausted();
		}
	}

	if (firstCr !== -1 && !crCheckTruncated) {
		const rem = budget.availableNormalUnits();
		if (rem >= n * 2) {
			budget.charge("sourceText", n * 2);
			docText = rawDocText.replace(/\r(?!\n)/g, "\n");
		} else {
			maxProcessable = Math.min(n, Math.floor(rem / 3));
			if (maxProcessable > 0) {
				budget.charge("sourceText", maxProcessable * 2);
			}
			docText = rawDocText.slice(0, maxProcessable).replace(/\r(?!\n)/g, "\n");
			crCheckTruncated = true;
			budget.markExhausted();
		}
	}

	const chunks: string[] = [];
	const excludedRanges: ExcludedMarkdownRange[] = [];
	const ambiguousRanges: AmbiguousRange[] = [];
	const suppressionRanges: SuppressionRange[] = [];
	const lineStarts: number[] = [0];
	const blockIdByLine: number[] = [1];

	let plainStart = 0;
	let currentBlockId = 0;
	let incompleteFrom: number | null = crCheckTruncated ? maxProcessable : null;

	const recordNewlinesUpTo = (fromOffset: number, toOffset: number, blockId: number): boolean => {
		if (toOffset <= fromOffset) {
			return true;
		}
		if (!budget.charge("grammarState", toOffset - fromOffset)) {
			return false;
		}
		const cappedTo = Math.min(toOffset, docText.length);
		for (let p = fromOffset; p < cappedTo; p++) {
			if (docText.charCodeAt(p) === 10) {
				const nextStart = p + 1;
				const lastRecorded = lineStarts[lineStarts.length - 1];
				if (nextStart > lastRecorded) {
					lineStarts.push(nextStart);
					blockIdByLine.push(blockId);
				}
			}
		}
		return true;
	};

	const setLineBlockId = (lineStartOffset: number, blockId: number) => {
		if (lineStartOffset === 0) {
			blockIdByLine[0] = blockId;
			return;
		}
		const lastIdx = lineStarts.length - 1;
		if (lineStarts[lastIdx] === lineStartOffset) {
			blockIdByLine[lastIdx] = blockId;
			return;
		}
		if (lineStartOffset > lineStarts[lastIdx]) {
			lineStarts.push(lineStartOffset);
			blockIdByLine.push(blockId);
			return;
		}
		const idx = lineIndexAtOffset(lineStarts, lineStartOffset);
		blockIdByLine[idx] = blockId;
	};

	let totalMaskedLen = 0;

	const flushPlainUpTo = (end: number): boolean => {
		if (end > plainStart) {
			const len = end - plainStart;
			if (!budget.charge("sourceText", len)) {
				return false;
			}
			const chunk = rawDocText.slice(plainStart, end);
			totalMaskedLen += chunk.length;
			chunks.push(chunk);
			plainStart = end;
		}
		return true;
	};

	const pushMaskRange = (start: number, end: number): boolean => {
		if (!flushPlainUpTo(start)) return false;
		if (end > start) {
			if (!budget.charge("sourceText", end - start)) {
				return false;
			}
			const maskedChunk = maskRangePreservingNewlines(rawDocText, start, end);
			totalMaskedLen += maskedChunk.length;
			chunks.push(maskedChunk);
			plainStart = end;
		}
		return true;
	};

	const pushExcludedRange = (start: number, end: number, blockId: number): boolean => {
		if (end > start) {
			if (!recordNewlinesUpTo(start, end, blockId)) {
				return false;
			}
			excludedRanges.push({ from: start, to: end });
		}
		return pushMaskRange(start, end);
	};

	const ctx: ScanContext = {
		docText,
		rawDocText,
		n: maxProcessable,
		budget,
		noCodeCloserBeforeByLen: new Map(),
		noHtmlCloserBeforeByTag: new Map(),
		noDoubleDollarBefore: null,
		noStandaloneDoubleDollarBefore: null,
		noSingleDollarLineEnd: null,
		lastLineContainerPrefix: null
	};

	const containers: BlockContainer[] = [];
	let inParagraph = false;
	let i = 0;
	let activeInlineSuppressionStart = -1;
	let currentLineEnd = -1;

	const triggerIncompleteAt = (offset: number) => {
		budget.markExhausted();
		if (incompleteFrom === null || offset < incompleteFrom) {
			incompleteFrom = offset;
		}
	};

	budget.setStage("grammar");
	if (incompleteFrom === null) {
		while (i < maxProcessable) {
			budget.setDynamicReserve(INCOMPLETE_TERMINATION_RESERVE + 14 * i);
			if (budget.availableNormalUnits() <= 16) {
				budget.charge("grammarState", 1);
				budget.markExhausted();
				triggerIncompleteAt(i);
				break;
			}

			const atLineStart = i === 0 || docText[i - 1] === "\n";

			if (atLineStart) {
				const lineLookup = findLineEndBounded(docText, i, maxProcessable, budget, "sourceText");
				if (lineLookup.aborted) {
					triggerIncompleteAt(i);
					break;
				}
				const lineEnd = lineLookup.lineEnd;
				const lineSpan = Math.max(0, lineEnd - i);
				if (!budget.charge("grammarState", lineSpan + containers.length + 4)) {
					triggerIncompleteAt(i);
					break;
				}
				currentLineEnd = lineEnd;
				const nextLineStart = lineEnd < maxProcessable ? lineEnd + 1 : maxProcessable;
				const wasInParagraph = inParagraph;

				const { pos: j, relIndent, isBlank, containerChanged } = parseLineContainers(
					docText,
					i,
					lineEnd,
					containers,
					inParagraph
				);

				if (containerChanged) {
					inParagraph = false;
					ctx.noCodeCloserBeforeByLen.clear();
					ctx.noHtmlCloserBeforeByTag.clear();
				}

				if (isBlank) {
					if (activeInlineSuppressionStart !== -1) {
						if (
							!insertSortedRange(
								suppressionRanges,
								{
									from: activeInlineSuppressionStart,
									to: i,
									reason: "delimiter-conflict"
								},
								budget
							)
						) {
							triggerIncompleteAt(i);
							break;
						}
						activeInlineSuppressionStart = -1;
					}
					inParagraph = false;
					currentBlockId += 1;
					setLineBlockId(i, currentBlockId);
					if (nextLineStart > lineEnd && nextLineStart <= maxProcessable) {
						if (!recordNewlinesUpTo(lineEnd, nextLineStart, currentBlockId)) {
							triggerIncompleteAt(i);
							break;
						}
					}
					i = nextLineStart;
					continue;
				}

				// CommonMark §4.4 indented code block
				if (!inParagraph && relIndent >= 4) {
					if (activeInlineSuppressionStart !== -1) {
						if (
							!insertSortedRange(
								suppressionRanges,
								{
									from: activeInlineSuppressionStart,
									to: i,
									reason: "delimiter-conflict"
								},
								budget
							)
						) {
							triggerIncompleteAt(i);
							break;
						}
						activeInlineSuppressionStart = -1;
					}
					currentBlockId += 1;
					setLineBlockId(i, currentBlockId);
					if (!pushExcludedRange(i, nextLineStart, currentBlockId)) {
						triggerIncompleteAt(i);
						break;
					}
					i = nextLineStart;
					continue;
				}

				// Fenced code blocks (``` or ~~~)
				const fenceOpener = parseFenceOpener(docText, j, lineEnd, relIndent);
				if (fenceOpener) {
					if (activeInlineSuppressionStart !== -1) {
						if (
							!insertSortedRange(
								suppressionRanges,
								{
									from: activeInlineSuppressionStart,
									to: i,
									reason: "delimiter-conflict"
								},
								budget
							)
						) {
							triggerIncompleteAt(i);
							break;
						}
						activeInlineSuppressionStart = -1;
					}
					const { fenceChar, fenceLen } = fenceOpener;
					if (!budget.charge("grammarState", containers.length + 2)) {
						triggerIncompleteAt(i);
						break;
					}
					const fenceContainers: readonly BlockContainer[] = [...containers];
					let pos = nextLineStart;
					let blockEnd = pos;
					let fenceAborted = false;

					while (pos < maxProcessable) {
						const nextLookup = findLineEndBounded(
							docText,
							pos,
							maxProcessable,
							budget,
							"sourceText"
						);
						if (nextLookup.aborted) {
							fenceAborted = true;
							break;
						}
						const nextLineEnd = nextLookup.lineEnd;
						if (!budget.charge("grammarState", (nextLineEnd - pos) + fenceContainers.length + 4)) {
							fenceAborted = true;
							break;
						}
						const lineMatch = matchExistingContainers(
							docText,
							pos,
							nextLineEnd,
							fenceContainers
						);
						if (lineMatch.matchedCount < fenceContainers.length) {
							break;
						}
						const afterContainers = peekIndentColumns(
							docText,
							lineMatch.cursor,
							nextLineEnd
						);
						const k = afterContainers.pos;
						let closeEnd = k;
						while (closeEnd < nextLineEnd && docText[closeEnd] === fenceChar) {
							closeEnd++;
						}
						const closeLen = closeEnd - k;
						let tail = closeEnd;
						while (
							tail < nextLineEnd &&
							(isSpaceOrTab(docText[tail]) || docText[tail] === "\r")
						) {
							tail++;
						}
						const isClosingFence =
							afterContainers.cols <= 3 && closeLen >= fenceLen && tail === nextLineEnd;
						if (isClosingFence) {
							// F-02: Preserve exact closing fence end boundary (exclude trailing EOL)
							blockEnd = nextLineEnd;
							pos = nextLineEnd;
							break;
						}
						blockEnd = nextLineEnd < maxProcessable ? nextLineEnd + 1 : maxProcessable;
						pos = blockEnd;
					}

					if (fenceAborted) {
						triggerIncompleteAt(i);
						break;
					}

					inParagraph = false;
					currentBlockId += 1;
					setLineBlockId(i, currentBlockId);
					if (!pushExcludedRange(i, blockEnd, currentBlockId)) {
						triggerIncompleteAt(i);
						break;
					}
					i = blockEnd;
					if (i < maxProcessable && docText[i] === "\n") {
						currentLineEnd = i;
					}
					continue;
				}

				const endsParagraph: boolean =
					relIndent <= 3 &&
					(isAtxHeadingLine(docText, j, lineEnd) ||
						isThematicBreakLine(docText, j, lineEnd) ||
						(inParagraph && isSetextHeadingUnderline(docText, j, lineEnd)));
				if (!wasInParagraph || containerChanged || endsParagraph || currentBlockId === 0) {
					currentBlockId += 1;
				}
				setLineBlockId(i, currentBlockId);
				inParagraph = !endsParagraph;
			} else if (i > currentLineEnd) {
				const lineLookup = findLineEndBounded(docText, i, maxProcessable, budget, "sourceText");
				if (lineLookup.aborted) {
					triggerIncompleteAt(i);
					break;
				}
				currentLineEnd = lineLookup.lineEnd;
			}

			if (i >= maxProcessable) break;

			// Fast forward over plain non-delimiter prose on the current line
			const scanEnd = Math.min(maxProcessable, currentLineEnd + 1);
			const plainRunStart = i;
			while (i < scanEnd) {
				const code = docText.charCodeAt(i);
				if (
					code === 92 ||
					code === 96 ||
					code === 36 ||
					code === 60 ||
					code === 10
				) {
					break;
				}
				i += 1;
			}
			if (i > plainRunStart) {
				if (!budget.charge("grammarState", i - plainRunStart)) {
					triggerIncompleteAt(plainRunStart);
					break;
				}
			}
			if (i >= maxProcessable) break;

			const ch = docText[i];
			if (ch === "\n") {
				if (!budget.charge("grammarState", 1)) {
					triggerIncompleteAt(i);
					break;
				}
				const nextStart = i + 1;
				if (nextStart > lineStarts[lineStarts.length - 1]) {
					lineStarts.push(nextStart);
					blockIdByLine.push(currentBlockId || 1);
				}
				i = nextStart;
				continue;
			}

			// 2. Escaped backslashes, dollars, backticks, and HTML openers
			if (ch === "\\" && i + 1 < maxProcessable) {
				const next = docText[i + 1];
				if (next === "\\" || next === "$" || next === "`" || next === "<") {
					if (!budget.charge("grammarState", 2)) {
						triggerIncompleteAt(i);
						break;
					}
					i += 2;
					continue;
				}
			}

			// 3. Inline code (`...`, ``...``, etc.)
			if (ch === "`") {
				const codeRes = scanInlineCodeSpanBounded(ctx, i, inParagraph, containers);
				if (codeRes.aborted) {
					triggerIncompleteAt(i);
					break;
				}
				if (codeRes.closeEnd !== -1) {
					if (!pushExcludedRange(i, codeRes.closeEnd, currentBlockId || 1)) {
						triggerIncompleteAt(i);
						break;
					}
					i = codeRes.closeEnd;
				} else {
					i = codeRes.tickEnd;
				}
				continue;
			}

			// 4. Display math ($$...$$)
			if (ch === "$" && i + 1 < maxProcessable && docText[i + 1] === "$") {
				const curLs = lineStarts[lineStarts.length - 1] ?? 0;
				const dispRes = resolveDisplayMathBounded(ctx, i, inParagraph, containers, 0, curLs);
				if (dispRes.kind === "aborted") {
					triggerIncompleteAt(i);
					break;
				}
				if (dispRes.kind === "definite") {
					let exclEnd = dispRes.closeEnd;
					let tail = exclEnd;
					const tailAvail = Math.max(0, Math.floor(budget.availableNormalUnits() / 2));
					const tailLimit = Math.min(maxProcessable, tail + tailAvail);
					while (tail < tailLimit && isSpaceOrTab(docText[tail])) {
						tail += 1;
					}
					const tailSteps = tail - exclEnd;
					if (tailSteps > 0 && (!budget.charge("sourceText", tailSteps) || !budget.charge("grammarState", tailSteps))) {
						triggerIncompleteAt(i);
						break;
					}
					if (tail >= tailLimit && tail < maxProcessable && isSpaceOrTab(docText[tail])) {
						budget.markExhausted();
						triggerIncompleteAt(i);
						break;
					}
					if (tail === maxProcessable || docText[tail] === "\n" || docText[tail] === "\r") {
						// F-02 M05: Preserve trailing spaces/tabs on closing standalone `$$` line before EOL/EOF
						if (
							exclEnd > i + 2 &&
							docText[exclEnd - 1] === "$" &&
							docText[exclEnd - 2] === "$"
						) {
							exclEnd = tail;
						}
						if (tail < maxProcessable && docText[tail] === "\r") {
							tail += 1;
						}
						if (tail === maxProcessable || docText[tail] === "\n") {
							inParagraph = false;
						}
					}
					if (!pushExcludedRange(i, exclEnd, currentBlockId || 1)) {
						triggerIncompleteAt(i);
						break;
					}
					i = exclEnd;
				} else if (dispRes.kind === "ambiguous") {
					if (
						!recordNewlinesUpTo(i, dispRes.codeEnd, currentBlockId || 1) ||
						!pushMaskRange(i, dispRes.codeEnd)
					) {
						triggerIncompleteAt(i);
						break;
					}
					if (dispRes.codeStart > i) {
						ambiguousRanges.push({
							from: i,
							to: dispRes.codeStart,
							reason: "delimiter-conflict"
						});
					}
					if (dispRes.mathEnd > dispRes.codeStart) {
						excludedRanges.push({ from: dispRes.codeStart, to: dispRes.mathEnd });
					}
					if (dispRes.codeEnd > dispRes.mathEnd) {
						ambiguousRanges.push({
							from: dispRes.mathEnd,
							to: dispRes.codeEnd,
							reason: "delimiter-conflict"
						});
					}
					if (activeInlineSuppressionStart === -1) {
						activeInlineSuppressionStart = i;
					}
					i = dispRes.codeEnd;
				} else if (dispRes.kind === "conservative-suppress") {
					if (
						!insertSortedRange(
							suppressionRanges,
							{
								from: i,
								to: dispRes.suppressEnd,
								reason: "conservative-wins"
							},
							budget
						)
					) {
						triggerIncompleteAt(i);
						break;
					}
					i += 2;
				} else {
					i += 2;
				}
				continue;
			}

			// 5. Inline math ($...$)
			if (ch === "$" && i + 1 < maxProcessable && !isWhitespace(docText[i + 1])) {
				const inlRes = resolveInlineMathBounded(ctx, i, inParagraph, containers, true, 0);
				if (inlRes.kind === "aborted") {
					triggerIncompleteAt(i);
					break;
				}
				if (inlRes.kind === "definite") {
					if (!pushExcludedRange(i, inlRes.closeEnd, currentBlockId || 1)) {
						triggerIncompleteAt(i);
						break;
					}
					i = inlRes.closeEnd;
				} else if (inlRes.kind === "ambiguous") {
					if (
						!recordNewlinesUpTo(i, inlRes.codeEnd, currentBlockId || 1) ||
						!pushMaskRange(i, inlRes.codeEnd)
					) {
						triggerIncompleteAt(i);
						break;
					}
					if (inlRes.codeStart > i) {
						ambiguousRanges.push({
							from: i,
							to: inlRes.codeStart,
							reason: "delimiter-conflict",
							...(inlRes.quickFixDollarOffset !== undefined
								? { quickFixDollarOffset: inlRes.quickFixDollarOffset }
								: {})
						});
					}
					if (inlRes.mathEnd > inlRes.codeStart) {
						excludedRanges.push({ from: inlRes.codeStart, to: inlRes.mathEnd });
					}
					if (inlRes.codeEnd > inlRes.mathEnd) {
						ambiguousRanges.push({
							from: inlRes.mathEnd,
							to: inlRes.codeEnd,
							reason: "delimiter-conflict",
							...(inlRes.quickFixDollarOffset !== undefined
								? { quickFixDollarOffset: inlRes.quickFixDollarOffset }
								: {})
						});
					}
					if (activeInlineSuppressionStart === -1) {
						activeInlineSuppressionStart = i;
					}
					i = inlRes.codeEnd;
				} else {
					i += 1;
				}
				continue;
			}

			// 6. Excluded HTML code/pre/script/style/textarea/comment elements
			if (ch === "<") {
				const htmlRes = findExcludedHtmlTagRangeEnd(ctx, i, inParagraph, containers);
				if (htmlRes.aborted) {
					triggerIncompleteAt(i);
					break;
				}
				if (htmlRes.end !== -1) {
					const isBlockTag = !/^<code(?=[\s>/])/i.test(docText.slice(i, i + 6));
					if (!pushExcludedRange(i, htmlRes.end, currentBlockId || 1)) {
						triggerIncompleteAt(i);
						break;
					}
					if (isBlockTag) {
						let tail = htmlRes.end;
						while (
							tail < maxProcessable &&
							(isSpaceOrTab(docText[tail]) || docText[tail] === "\r")
						) {
							tail += 1;
						}
						if (tail === maxProcessable || docText[tail] === "\n") {
							inParagraph = false;
						}
					}
					i = htmlRes.end;
					continue;
				}
			}

			i += 1;
		}
	}

	const phase2Exhausted = incompleteFrom !== null || budget.exhausted;
	if (phase2Exhausted && incompleteFrom === null) {
		incompleteFrom = i;
	}

	// Release Phase 3 reserve cleanly for Phase 3 precharged operations (termination reserve stays protected)
	budget.beginPhase3(INCOMPLETE_TERMINATION_RESERVE);
	budget.setStage("extraction");

	let rawEligibleTokens: DocumentArrowToken[] = [];
	let phase3Failed = false;

	const rawEligibleTokensFailSafe = () => {
		excludedRanges.length = 0;
		ambiguousRanges.length = 0;
		suppressionRanges.length = 0;
	};

	if (!phase2Exhausted) {
		if (activeInlineSuppressionStart !== -1) {
			if (
				!insertSortedRange(
					suppressionRanges,
					{
						from: activeInlineSuppressionStart,
						to: n,
						reason: "delimiter-conflict"
					},
					budget
				)
			) {
				phase3Failed = true;
			}
			activeInlineSuppressionStart = -1;
		}
		if (!phase3Failed && !flushPlainUpTo(n)) {
			phase3Failed = true;
		}
	} else {
		const incAt = incompleteFrom!;
		if (!flushPlainUpTo(incAt)) {
			phase3Failed = true;
		}
		if (!phase3Failed && activeInlineSuppressionStart !== -1 && activeInlineSuppressionStart < incAt) {
			if (
				!insertSortedRange(
					suppressionRanges,
					{
						from: activeInlineSuppressionStart,
						to: incAt,
						reason: "delimiter-conflict"
					},
					budget
				)
			) {
				phase3Failed = true;
			}
			activeInlineSuppressionStart = -1;
		}
	}

	// Precharge BEFORE materializing `masked` (no uncounted chunks.join)
	let masked = "";
	if (!phase3Failed && totalMaskedLen > 0) {
		if (budget.charge("sourceText", totalMaskedLen)) {
			masked = chunks.length === 1 ? chunks[0] : chunks.join("");
		} else {
			phase3Failed = true;
		}
	}

	const blockInfo: MarkdownBlockInfo = {
		lineStarts: phase3Failed ? [0] : lineStarts,
		blockIdByLine: phase3Failed ? [1] : blockIdByLine,
		excludedRanges,
		masked
	};

	// Phase 3: Fully precharged linear token extraction, unsafe ID scan, box dependency & diagnostics
	if (!phase3Failed && masked.length > 0) {
		const ext = extractSafePlainTokensFromMasked(
			masked,
			rawDocText,
			excludedRanges,
			suppressionRanges,
			ambiguousRanges,
			incompleteFrom,
			budget
		);
		if (!ext.ok) {
			phase3Failed = true;
		} else {
			rawEligibleTokens = ext.tokens;
		}
	}

	budget.setStage("unsafeDependency");
	const uncertainArrowIds = new Set<string>();
	const finiteUnsafeMerged = !phase3Failed
		? mergeTwoSortedRanges(ambiguousRanges, suppressionRanges, budget)
		: { merged: [], ok: false };

	if (!phase3Failed && !finiteUnsafeMerged.ok) {
		phase3Failed = true;
	}

	if (!phase3Failed && finiteUnsafeMerged.merged.length > 0) {
		if (!scanDisjointUnsafeIds(rawDocText, finiteUnsafeMerged.merged, budget, uncertainArrowIds)) {
			phase3Failed = true;
		}
	}

	// Prefix ID dependency check against incompleteFrom using Phase 1 raw inventory lastOffsetById
	if (!phase3Failed && incompleteFrom !== null && rawEligibleTokens.length > 0) {
		if (!budget.charge("rangesTokens", rawEligibleTokens.length)) {
			phase3Failed = true;
		} else {
			for (const tok of rawEligibleTokens) {
				const lastOff = inventory.lastOffsetById.get(tok.data.identifier);
				if (lastOff !== undefined && lastOff >= incompleteFrom) {
					uncertainArrowIds.add(tok.data.identifier);
				}
			}
		}
	}

	// Strictly linear O(T + U + L) box-spanning dependency check (reused in relationshipDiagnostics)
	let rawPairing: BoxPairingResult | null = null;
	if (!phase3Failed && (finiteUnsafeMerged.merged.length > 0 || incompleteFrom !== null)) {
		if (!budget.charge("rangesTokens", finiteUnsafeMerged.merged.length + 1)) {
			phase3Failed = true;
		} else {
			const unsafeAll = [...finiteUnsafeMerged.merged];
			if (incompleteFrom !== null && incompleteFrom < n) {
				unsafeAll.push({ from: incompleteFrom, to: n });
			}
		if (rawEligibleTokens.length > 0 && !phase3Failed) {
			const pairedRaw = pairBoxTokensWithinBlocksInternal(rawEligibleTokens, rawDocText, blockInfo, budget);
			if (!pairedRaw.ok) {
				phase3Failed = true;
			} else {
				rawPairing = pairedRaw.result;
				const logU = Math.max(1, Math.ceil(Math.log2(unsafeAll.length + 2)));
				const pairsCost =
					rawPairing.pairs.size * logU +
					finiteUnsafeMerged.merged.length * 2 +
					rawPairing.unclosedOpens.length * 2 +
					lineStarts.length;
				if (!budget.charge("rangesTokens", pairsCost)) {
					phase3Failed = true;
				} else {
					for (const [openTok, closeTok] of rawPairing.pairs.entries()) {
						if (doesRangeOverlapSorted(unsafeAll, openTok.to, closeTok.from)) {
							uncertainArrowIds.add(openTok.data.identifier);
						}
					}
					// Map max unsafe end offset per blockId in O(U + L) monotonic cursor (zero binary search loop)
					const maxUnsafeEndByBlock = new Map<number, number>();
					let uLineCursor = 0;
					for (const u of finiteUnsafeMerged.merged) {
						while (
							uLineCursor + 1 < lineStarts.length &&
							lineStarts[uLineCursor + 1] <= u.from
						) {
							uLineCursor += 1;
						}
						const ub = blockIdByLine[uLineCursor] ?? 1;
						const curMax = maxUnsafeEndByBlock.get(ub);
						if (curMax === undefined || u.to > curMax) {
							maxUnsafeEndByBlock.set(ub, u.to);
						}
					}
					const hasIncompleteTail = incompleteFrom !== null && incompleteFrom < n;
					let unclosedLineCursor = 0;
					for (const unclosed of rawPairing.unclosedOpens) {
						if (hasIncompleteTail) {
							uncertainArrowIds.add(unclosed.data.identifier);
							continue;
						}
						while (
							unclosedLineCursor + 1 < lineStarts.length &&
							lineStarts[unclosedLineCursor + 1] <= unclosed.from
						) {
							unclosedLineCursor += 1;
						}
						const unclosedBlockId = blockIdByLine[unclosedLineCursor] ?? 1;
						const maxEnd = maxUnsafeEndByBlock.get(unclosedBlockId);
						if (maxEnd !== undefined && maxEnd > unclosed.from) {
							uncertainArrowIds.add(unclosed.data.identifier);
						}
					}
				}
			}
		}
		}
	}

	// Filter final safe eligible tokens inside budget
	let tokens: DocumentArrowToken[] = [];
	if (!phase3Failed && rawEligibleTokens.length > 0) {
		if (!budget.charge("rangesTokens", rawEligibleTokens.length)) {
			phase3Failed = true;
		} else {
			tokens =
				uncertainArrowIds.size === 0
					? rawEligibleTokens
					: rawEligibleTokens.filter((t) => !uncertainArrowIds.has(t.data.identifier));
		}
	}

	// Phase 3b: Box pairing + relationship groups + ordered diagnostics inside SAME WorkBudget
	budget.setStage("relationshipDiagnostics");
	let boxPairing: BoxPairingResult = createEmptyBoxPairingResult();
	let diagnosticsReport: StructuralDiagnosticsReport = {
		groups: [],
		diagnostics: [],
		tokenCount: 0
	};

	if (!phase3Failed) {
		let projectedPairing: BoxPairingResult | null = null;
		if (rawPairing !== null) {
			const proj = projectPairingWithoutUncertainIds(rawPairing, uncertainArrowIds, budget);
			if (!proj.ok) {
				phase3Failed = true;
			} else {
				projectedPairing = proj.result;
			}
		} else {
			const pairedSafe = pairBoxTokensWithinBlocksInternal(tokens, rawDocText, blockInfo, budget);
			if (!pairedSafe.ok) {
				phase3Failed = true;
			} else {
				projectedPairing = pairedSafe.result;
			}
		}
		if (!phase3Failed && projectedPairing !== null) {
			boxPairing = projectedPairing;
			const built = buildBoundedDiagnosticsReport(tokens, rawDocText, blockInfo, budget, boxPairing);
			if (!built.ok) {
				phase3Failed = true;
			} else {
				diagnosticsReport = built.report;
			}
		}
	}

	if (phase3Failed) {
		incompleteFrom = 0;
		rawEligibleTokens = [];
		tokens = [];
		rawEligibleTokensFailSafe();
		boxPairing = createEmptyBoxPairingResult();
		diagnosticsReport = { groups: [], diagnostics: [], tokenCount: 0 };
		blockInfo.masked = "";
	}

	// Final incomplete termination record within reserved budget (zero overshoot)
	if (incompleteFrom !== null || phase3Failed || budget.exhausted) {
		const incOffset = phase3Failed ? 0 : (incompleteFrom ?? maxProcessable);
		incompleteFrom = incOffset;
		budget.enterTermination();
		budget.chargeTermination(INCOMPLETE_TERMINATION_RESERVE);
		if (incOffset < n) {
			ambiguousRanges.push({
				from: incOffset,
				to: n,
				reason: "analysis-incomplete"
			});
			suppressionRanges.push({
				from: incOffset,
				to: n,
				reason: "analysis-incomplete"
			});
		}
	} else {
		budget.chargeTermination(4);
	}

	const metrics = budget.toMetrics();
	diagnosticsReport.work = metrics;

	return {
		docLength: n,
		blockInfo,
		excludedRanges,
		ambiguousRanges,
		suppressionRanges,
		tokens,
		rawEligibleTokens,
		uncertainArrowIds,
		lexicalIdInventory: inventory.ids,
		inventoryComplete: inventory.complete,
		analysisIncomplete: incompleteFrom !== null,
		incompleteFrom,
		boxPairing,
		diagnosticsReport,
		work: metrics
	};
}

export function analyzeDocumentSnapshot(
	rawDocText: string,
	options?: AnalysisOptions
): DocumentAnalysisSnapshot {
	return runBoundedMarkdownAnalysis(rawDocText, options);
}

/**
 * Masks Markdown excluded regions (fenced code blocks including arbitrarily nested
 * blockquote/callout/list containers, CommonMark indented code blocks, inline code,
 * block math `$$...$$`, and inline math `$...$`) with spaces while preserving exact
 * string length and line breaks so character offsets match `docText` 1:1.
 */
export function analyzeExcludedMarkdown(rawDocText: string): MarkdownBlockInfo {
	return runBoundedMarkdownAnalysis(rawDocText).blockInfo;
}

export function lineIndexAtOffset(lineStarts: readonly number[], offset: number): number {
	if (lineStarts.length === 0 || offset <= 0) return 0;
	let lo = 0;
	let hi = lineStarts.length - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		const start = lineStarts[mid];
		if (start === offset) return mid;
		if (start < offset) {
			lo = mid + 1;
		} else {
			hi = mid - 1;
		}
	}
	return Math.max(0, hi);
}

export function getLineNumberAtOffset(docText: string, offset: number, blockInfo?: MarkdownBlockInfo): number {
	if (blockInfo) {
		return lineIndexAtOffset(blockInfo.lineStarts, offset) + 1;
	}
	let line = 1;
	const clamped = Math.max(0, Math.min(offset, docText.length));
	for (let i = 0; i < clamped; i++) {
		if (docText[i] === "\n" || (docText[i] === "\r" && docText[i + 1] !== "\n")) line++;
	}
	return line;
}

export function getBlockIdAtOffset(docText: string, offset: number, blockInfo?: MarkdownBlockInfo): number {
	const info = blockInfo ?? analyzeExcludedMarkdown(docText);
	const idx = lineIndexAtOffset(info.lineStarts, offset);
	return info.blockIdByLine[idx] ?? 1;
}

export function getExcludedMarkdownRanges(docText: string): ExcludedMarkdownRange[] {
	return analyzeExcludedMarkdown(docText).excludedRanges;
}

export function isRangeInExcludedMarkdown(
	docText: string,
	from: number,
	to: number,
	excludedRanges?: ExcludedMarkdownRange[]
): boolean {
	if (from < 0 || to < from || to > docText.length) {
		return false;
	}
	const ranges = excludedRanges ?? getExcludedMarkdownRanges(docText);
	if (from === to) {
		return ranges.some((r) => from > r.from && from < r.to);
	}
	return ranges.some((r) => from < r.to && to > r.from);
}

/**
 * Extracts valid `{...}` arrow tokens from text whose excluded Markdown contexts
 * (code/math) have already been masked or filtered by DOM ancestors (e.g. Reading View).
 */
export function scanPlainTextArrowTokens(
	plainText: string,
	rawSourceText: string = plainText,
	excludedRanges?: readonly ExcludedMarkdownRange[]
): DocumentArrowToken[] {
	const tokens: DocumentArrowToken[] = [];

	ARROW_TOKEN_REGEX.lastIndex = 0;
	let exclIdx = 0;
	const exclLen = excludedRanges ? excludedRanges.length : 0;
	let match: RegExpExecArray | null;
	while ((match = ARROW_TOKEN_REGEX.exec(plainText)) !== null) {
		const from = match.index;
		const to = from + match[0].length;
		const raw = rawSourceText.slice(from, to);
		if (match[0] !== raw) continue;
		if (excludedRanges && exclLen > 0) {
			while (exclIdx < exclLen && excludedRanges[exclIdx].to <= from) {
				exclIdx += 1;
			}
			if (
				exclIdx < exclLen &&
				from < excludedRanges[exclIdx].to &&
				to > excludedRanges[exclIdx].from
			) {
				continue;
			}
		}
		const data = arrowSourceToArrowIdentifierData(match[0].slice(1, -1));
		if (!data.identifier || !data.identifier.trim()) continue;
		tokens.push({ from, to, raw, data });
	}

	return tokens;
}

export function isRangeInUnsafeMarkdown(
	docText: string,
	from: number,
	to: number,
	snapshot?: DocumentAnalysisSnapshot
): boolean {
	if (from < 0 || to < from || to > docText.length) {
		return false;
	}
	const snap = snapshot ?? analyzeDocumentSnapshot(docText);
	if (snap.analysisIncomplete && snap.incompleteFrom !== null && to > snap.incompleteFrom) {
		if (from < to || from >= snap.incompleteFrom) {
			return true;
		}
	}
	const checkRanges = (ranges: readonly { from: number; to: number }[]): boolean => {
		if (from === to) {
			return ranges.some((r) => from > r.from && from < r.to);
		}
		return doesRangeOverlapSorted(ranges, from, to);
	};
	return (
		checkRanges(snap.excludedRanges) ||
		checkRanges(snap.ambiguousRanges) ||
		checkRanges(snap.suppressionRanges)
	);
}

export function scanDocumentArrowTokens(docText: string): DocumentArrowToken[] {
	return analyzeDocumentSnapshot(docText).tokens;
}

export function analyzeDocumentArrowTokens(docText: string): {
	tokens: DocumentArrowToken[];
	blockInfo: MarkdownBlockInfo;
	snapshot: DocumentAnalysisSnapshot;
} {
	const snapshot = analyzeDocumentSnapshot(docText);
	return { tokens: snapshot.tokens, blockInfo: snapshot.blockInfo, snapshot };
}

export function findAmbiguousDollarQuickFixTargets(
	docText: string,
	snapshot?: DocumentAnalysisSnapshot
): AmbiguousDollarQuickFixTarget[] {
	const snap = snapshot ?? analyzeDocumentSnapshot(docText);
	const targets: AmbiguousDollarQuickFixTarget[] = [];
	const seenOffsets = new Set<number>();

	for (const r of snap.ambiguousRanges) {
		if (r.reason !== "delimiter-conflict" || r.quickFixDollarOffset === undefined) {
			continue;
		}
		const offset = r.quickFixDollarOffset;
		if (seenOffsets.has(offset)) continue;
		if (
			offset < 0 ||
			offset >= docText.length ||
			docText[offset] !== "$" ||
			docText[offset + 1] === "$" ||
			isPositionBackslashEscaped(docText, offset)
		) {
			continue;
		}
		seenOffsets.add(offset);
		const line = getLineNumberAtOffset(docText, offset, snap.blockInfo);
		const snippetFrom = Math.max(0, offset - 8);
		const snippetTo = Math.min(docText.length, offset + 28);
		targets.push({
			offset,
			ambiguousFrom: r.from,
			ambiguousTo: r.to,
			line,
			snippet: docText.slice(snippetFrom, snippetTo).replace(/\r?\n/g, " ")
		});
	}

	return targets;
}

export function buildAmbiguousDollarQuickFixChanges(
	docText: string,
	targetOffset: number,
	precomputedSnapshot?: DocumentAnalysisSnapshot
): BuildQuickFixResult {
	if (!Number.isInteger(targetOffset) || targetOffset < 0 || targetOffset >= docText.length) {
		return {
			ok: false,
			reason: "invalid-offset",
			message: "Target dollar offset is out of bounds."
		};
	}
	if (
		docText[targetOffset] !== "$" ||
		docText[targetOffset + 1] === "$" ||
		isPositionBackslashEscaped(docText, targetOffset)
	) {
		return {
			ok: false,
			reason: "invalid-target",
			message: "Target offset is no longer an unescaped single '$' delimiter."
		};
	}
	const snap = precomputedSnapshot ?? analyzeDocumentSnapshot(docText);
	const targets = findAmbiguousDollarQuickFixTargets(docText, snap);
	if (!targets.some((t) => t.offset === targetOffset)) {
		return {
			ok: false,
			reason: "stale-conflict",
			message: "No suitable ambiguous literal '$' conflict exists at this offset."
		};
	}
	return {
		ok: true,
		targetOffset,
		changes: [{ from: targetOffset, to: targetOffset, insert: "\\" }]
	};
}

function getNonBoxRemovalRange(
	docText: string,
	tokenFrom: number,
	tokenTo: number
): { from: number; to: number } {
	let from = tokenFrom;
	let to = tokenTo;
	const prevChar = from > 0 ? docText[from - 1] : "";
	const nextChar = to < docText.length ? docText[to] : "";
	const lineStart = Math.max(
		0,
		docText.lastIndexOf("\n", from - 1) + 1,
		docText.lastIndexOf("\r", from - 1) + 1
	);
	const linePrefix = docText.slice(lineStart, from);
	const isContainerOrIndentPrefix =
		/^(?:[ \t>]|(?:[-*+]|\d{1,9}[.)])(?=[ \t]))*$/.test(linePrefix);

	if (isContainerOrIndentPrefix && (nextChar === " " || nextChar === "\t")) {
		while (to < docText.length && (docText[to] === " " || docText[to] === "\t")) {
			to += 1;
		}
	} else if (prevChar === " " && nextChar === " ") {
		const charBeforeSpace = from >= 2 ? docText[from - 2] : "\n";
		if (
			charBeforeSpace !== "\n" &&
			charBeforeSpace !== "\r" &&
			charBeforeSpace !== " " &&
			charBeforeSpace !== "\t"
		) {
			from -= 1;
		} else {
			to += 1;
		}
	} else if (
		prevChar === " " &&
		(to === docText.length || nextChar === "\n" || nextChar === "\r")
	) {
		const charBeforeSpace = from >= 2 ? docText[from - 2] : "\n";
		if (
			charBeforeSpace !== "\n" &&
			charBeforeSpace !== "\r" &&
			charBeforeSpace !== " " &&
			charBeforeSpace !== "\t"
		) {
			from -= 1;
		}
	} else if (
		(from === 0 || prevChar === "\n" || prevChar === "\r") &&
		nextChar === " "
	) {
		to += 1;
	}

	return { from, to };
}

export function applyTextChanges(
	docText: string,
	changes: readonly TextChangeSpec[]
): string {
	if (changes.length === 0) return docText;
	const sorted = [...changes].sort((a, b) => a.from - b.from || a.to - b.to);
	let out = "";
	let cursor = 0;
	for (const change of sorted) {
		if (change.from < cursor || change.to < change.from || change.to > docText.length) {
			throw new Error(`Invalid or overlapping change range [${change.from}, ${change.to}]`);
		}
		out += docText.slice(cursor, change.from);
		out += change.insert;
		cursor = change.to;
	}
	out += docText.slice(cursor);
	return out;
}

export function toTokenAnchorSnapshot(token: DocumentArrowToken): TokenAnchorSnapshot {
	return {
		from: token.from,
		to: token.to,
		raw: token.raw
	};
}

function createEmptyBoxPairingResult(): BoxPairingResult {
	return {
		pairs: new Map<DocumentArrowToken, DocumentArrowToken>(),
		closeToOpen: new Map<DocumentArrowToken, DocumentArrowToken>(),
		unclosedOpens: [],
		strayClosings: [],
		emptyBoxPairs: [],
		ambiguousTokens: new Set<DocumentArrowToken>()
	};
}

function isSpanWhitespaceOnly(text: string, from: number, to: number): boolean {
	for (let p = from; p < to; p++) {
		if (!isWhitespace(text[p])) return false;
	}
	return true;
}

function isSpanWhitespaceOnlyBounded(
	text: string,
	from: number,
	to: number,
	budget: WorkBudget
): { empty: boolean; aborted: boolean } {
	let p = from;
	while (p < to) {
		const avail = budget.availableNormalUnits();
		if (avail <= 0) {
			budget.charge("sourceText", 1);
			budget.markExhausted();
			return { empty: false, aborted: true };
		}
		const limit = Math.min(to, p + avail);
		let steps = 0;
		while (p < limit) {
			steps += 1;
			if (!isWhitespace(text[p])) {
				if (!budget.charge("sourceText", steps)) {
					return { empty: false, aborted: true };
				}
				return { empty: false, aborted: false };
			}
			p += 1;
		}
		if (!budget.charge("sourceText", steps)) {
			return { empty: false, aborted: true };
		}
	}
	return { empty: true, aborted: false };
}

function pairBoxTokensWithinBlocksInternal(
	tokens: readonly DocumentArrowToken[],
	docText: string,
	info: MarkdownBlockInfo,
	budget?: WorkBudget
): { result: BoxPairingResult; ok: boolean } {
	const result = createEmptyBoxPairingResult();
	if (tokens.length === 0) {
		if (budget && !budget.charge("rangesTokens", 1)) {
			return { result, ok: false };
		}
		return { result, ok: true };
	}

	const { pairs, closeToOpen, unclosedOpens, strayClosings, emptyBoxPairs, ambiguousTokens } = result;
	if (budget && !budget.charge("rangesTokens", tokens.length * 2)) {
		return { result: createEmptyBoxPairingResult(), ok: false };
	}
	const unclosedSlots: Array<DocumentArrowToken | undefined> = new Array(tokens.length);
	const emptyBoxSlots: Array<{ open: DocumentArrowToken; close: DocumentArrowToken } | undefined> =
		new Array(tokens.length);

	const openStacks = new Map<
		string,
		Array<{ token: DocumentArrowToken; blockId: number; ordinal: number; marked: boolean }>
	>();

	const lineStarts = info.lineStarts;
	const logL = Math.max(1, Math.ceil(Math.log2(lineStarts.length + 2)));
	const useLinearCursor = tokens.length * logL > lineStarts.length;
	let lineCursor = 0;
	let lastFrom = -1;
	let lastTo = -1;
	let isSortedAsc = true;
	let isDisjointAsc = true;

	for (let ordinal = 0; ordinal < tokens.length; ordinal++) {
		if (budget && !budget.charge("rangesTokens", 2)) {
			return { result: createEmptyBoxPairingResult(), ok: false };
		}
		const token = tokens[ordinal];
		if (token.from < lastFrom) isSortedAsc = false;
		if (token.from < lastTo) isDisjointAsc = false;

		let blockId: number;
		if (isSortedAsc && useLinearCursor) {
			while (lineCursor + 1 < lineStarts.length && lineStarts[lineCursor + 1] <= token.from) {
				if (budget && !budget.charge("rangesTokens", 1)) {
					return { result: createEmptyBoxPairingResult(), ok: false };
				}
				lineCursor += 1;
			}
			blockId = info.blockIdByLine[lineCursor] ?? 1;
		} else {
			if (budget && !budget.charge("rangesTokens", logL)) {
				return { result: createEmptyBoxPairingResult(), ok: false };
			}
			blockId = getBlockIdAtOffset(docText, token.from, info);
		}
		lastFrom = token.from;
		lastTo = Math.max(lastTo, token.to);

		const id = token.data.identifier;
		if (!id) continue;

		if (token.data.isBoxClosing) {
			const stack = openStacks.get(id);
			if (stack) {
				while (stack.length > 0 && stack[stack.length - 1].blockId !== blockId) {
					const stale = stack.pop()!;
					unclosedSlots[stale.ordinal] = stale.token;
				}
			}
			if (stack && stack.length > 0) {
				const top = stack[stack.length - 1];
				if (top.blockId === blockId && top.token.to <= token.from) {
					stack.pop();
					pairs.set(top.token, token);
					closeToOpen.set(token, top.token);
					if (!(isDisjointAsc && top.ordinal + 1 < ordinal)) {
						if (budget) {
							const ws = isSpanWhitespaceOnlyBounded(docText, top.token.to, token.from, budget);
							if (ws.aborted) {
								return { result: createEmptyBoxPairingResult(), ok: false };
							}
							if (ws.empty) {
								emptyBoxSlots[top.ordinal] = { open: top.token, close: token };
							}
						} else if (isSpanWhitespaceOnly(docText, top.token.to, token.from)) {
							emptyBoxSlots[top.ordinal] = { open: top.token, close: token };
						}
					}
					continue;
				}
			}
			strayClosings.push(token);
		} else if (token.data.isBox) {
			let stack = openStacks.get(id);
			if (!stack) {
				stack = [];
				openStacks.set(id, stack);
			}
			while (stack.length > 0 && stack[stack.length - 1].blockId !== blockId) {
				const stale = stack.pop()!;
				unclosedSlots[stale.ordinal] = stale.token;
			}
			let isAmbig = false;
			if (stack.length > 0) {
				ambiguousTokens.add(token);
				isAmbig = true;
				for (let s = stack.length - 1; s >= 0 && !stack[s].marked; s--) {
					stack[s].marked = true;
					ambiguousTokens.add(stack[s].token);
				}
			}
			stack.push({ token, blockId, ordinal, marked: isAmbig });
		}
	}

	if (budget && !budget.charge("rangesTokens", tokens.length)) {
		return { result: createEmptyBoxPairingResult(), ok: false };
	}

	for (const stack of openStacks.values()) {
		while (stack.length > 0) {
			const rem = stack.pop()!;
			unclosedSlots[rem.ordinal] = rem.token;
		}
	}

	for (let k = 0; k < tokens.length; k++) {
		if (unclosedSlots[k]) unclosedOpens.push(unclosedSlots[k]!);
		if (emptyBoxSlots[k]) emptyBoxPairs.push(emptyBoxSlots[k]!);
	}

	return { result, ok: true };
}

function projectPairingWithoutUncertainIds(
	rawPairing: BoxPairingResult,
	uncertainIds: ReadonlySet<string>,
	budget: WorkBudget
): { result: BoxPairingResult; ok: boolean } {
	if (uncertainIds.size === 0) {
		return { result: rawPairing, ok: true };
	}
	const cost =
		rawPairing.pairs.size * 2 +
		rawPairing.unclosedOpens.length +
		rawPairing.strayClosings.length +
		rawPairing.emptyBoxPairs.length +
		rawPairing.ambiguousTokens.size +
		1;
	if (!budget.charge("rangesTokens", cost)) {
		return { result: createEmptyBoxPairingResult(), ok: false };
	}

	const filtered = createEmptyBoxPairingResult();
	for (const [openTok, closeTok] of rawPairing.pairs.entries()) {
		if (!uncertainIds.has(openTok.data.identifier)) {
			filtered.pairs.set(openTok, closeTok);
			filtered.closeToOpen.set(closeTok, openTok);
		}
	}
	for (const tok of rawPairing.unclosedOpens) {
		if (!uncertainIds.has(tok.data.identifier)) filtered.unclosedOpens.push(tok);
	}
	for (const tok of rawPairing.strayClosings) {
		if (!uncertainIds.has(tok.data.identifier)) filtered.strayClosings.push(tok);
	}
	for (const pair of rawPairing.emptyBoxPairs) {
		if (!uncertainIds.has(pair.open.data.identifier)) filtered.emptyBoxPairs.push(pair);
	}
	for (const tok of rawPairing.ambiguousTokens) {
		if (!uncertainIds.has(tok.data.identifier)) filtered.ambiguousTokens.add(tok);
	}
	return { result: filtered, ok: true };
}

export function pairBoxTokensWithinBlocks(
	tokens: readonly DocumentArrowToken[],
	docText: string,
	blockInfo?: MarkdownBlockInfo
): BoxPairingResult {
	if (tokens.length === 0) return createEmptyBoxPairingResult();
	const info = blockInfo ?? analyzeExcludedMarkdown(docText);
	return pairBoxTokensWithinBlocksInternal(tokens, docText, info).result;
}

interface ClassifiedArrowTokens {
	start: DocumentArrowToken | null;
	ends: DocumentArrowToken[];
	boxClosings: DocumentArrowToken[];
}

function classifyArrowTokensForId(
	tokens: DocumentArrowToken[],
	targetId: string
): ClassifiedArrowTokens {
	let start: DocumentArrowToken | null = null;
	const ends: DocumentArrowToken[] = [];
	const boxClosings: DocumentArrowToken[] = [];

	for (const token of tokens) {
		if (token.data.identifier !== targetId) continue;

		if (token.data.isBoxClosing) {
			boxClosings.push(token);
		} else if (token.data.isStart) {
			if (start && token.data.isBox) {
				ends.push(token);
			} else if (!start) {
				start = token;
			} else {
				ends.push(token);
			}
		} else {
			ends.push(token);
		}
	}

	return { start, ends, boxClosings };
}

export function findAllArrowIdsAtOffset(
	docText: string,
	offset: number,
	snapshot?: DocumentAnalysisSnapshot
): string[] {
	if (offset < 0 || offset > docText.length) {
		return [];
	}

	const snap = snapshot ?? analyzeDocumentSnapshot(docText);
	if (snap.analysisIncomplete && snap.incompleteFrom !== null && offset >= snap.incompleteFrom) {
		return [];
	}
	const tokens = snap.tokens;
	const pairing = snap.boxPairing;

	const candidates: Array<{ id: string; spanLen: number; distance: number }> = [];

	// 1. Direct token hit
	for (const token of tokens) {
		if (offset >= token.from && offset <= token.to) {
			candidates.push({
				id: token.data.identifier,
				spanLen: token.to - token.from,
				distance: 0
			});
		}
	}

	// 2. Hit inside any paired box span within the same block
	for (const [openToken, closeToken] of pairing.pairs.entries()) {
		if (offset >= openToken.from && offset <= closeToken.to) {
			candidates.push({
				id: openToken.data.identifier,
				spanLen: closeToken.to - openToken.from,
				distance: 1
			});
		}
	}

	candidates.sort((a, b) => a.distance - b.distance || a.spanLen - b.spanLen);

	const orderedUnique: string[] = [];
	const seen = new Set<string>();
	for (const item of candidates) {
		if (!seen.has(item.id)) {
			seen.add(item.id);
			orderedUnique.push(item.id);
		}
	}
	return orderedUnique;
}

export function findArrowIdAtOffset(
	docText: string,
	offset: number,
	snapshot?: DocumentAnalysisSnapshot
): string | null {
	const matches = findAllArrowIdsAtOffset(docText, offset, snapshot);
	return matches.length > 0 ? matches[0] : null;
}

export function getArrowEditInitialState(
	docText: string,
	targetId: string,
	snapshot?: DocumentAnalysisSnapshot
): ArrowEditInitialState | null {
	if (!targetId) return null;

	const tokens = snapshot ? snapshot.tokens : scanDocumentArrowTokens(docText);
	const { start, ends } = classifyArrowTokensForId(tokens, targetId);
	if (!start) return null;

	const data = start.data;
	const isBox = Boolean(data.isBox);
	const baseType = data.type || MARGIN;
	const arrowType = isBox
		? baseType === MARGIN
			? BOX
			: `${baseType},${BOX}`
		: baseType;

	return {
		identifier: data.identifier,
		color: data.color ?? "",
		boxColor: data.boxColor ?? "",
		arrowType,
		isBox,
		track: data.track !== undefined ? String(data.track) : "",
		arrowhead: data.arrowArrowhead === ARROW ? "double" : "default",
		lineStyle: data.lineStyle ?? "solid",
		label: data.label ?? "",
		labelOrientation: data.labelOrientation,
		endCount: ends.length
	};
}

export function buildEditArrowChanges(
	docText: string,
	oldId: string,
	updatedStart: ArrowStartTagInput,
	newId: string,
	defaultOrientation?: LabelOrientation,
	options?: AnalysisOptions & { precomputedSnapshot?: DocumentAnalysisSnapshot }
): TextChangeSpec[] {
	if (!oldId) return [];

	const sanitizedNewId = newId.trim() || oldId;
	if (!sanitizedNewId || sanitizedNewId.includes("{") || sanitizedNewId.includes("}") || sanitizedNewId.includes("|")) {
		return [];
	}
	const snapshot = options?.precomputedSnapshot ?? analyzeDocumentSnapshot(docText, options);
	if (!snapshot.inventoryComplete || snapshot.uncertainArrowIds.has(oldId)) {
		return [];
	}

	const isRename = sanitizedNewId !== oldId;
	if (isRename) {
		if (!snapshot.inventoryComplete) {
			return [];
		}
		if (
			snapshot.lexicalIdInventory.has(sanitizedNewId) ||
			snapshot.uncertainArrowIds.has(sanitizedNewId)
		) {
			return [];
		}
	}

	const tokens = snapshot.tokens;
	const { start, ends, boxClosings } = classifyArrowTokensForId(tokens, oldId);

	if (!start && ends.length === 0 && boxClosings.length === 0) {
		return [];
	}

	const newIsBox = Boolean(
		updatedStart.isBox ||
			(updatedStart.type && updatedStart.type.toLowerCase().includes(BOX))
	);

	// Pair existing box opening tags of `oldId` with their matching `{/oldId}` closing tags
	const matchedClosingByOpen = new Map<DocumentArrowToken, DocumentArrowToken>();
	const openStack: DocumentArrowToken[] = [];
	for (const token of tokens) {
		if (token.data.identifier !== oldId) continue;
		if (token.data.isBoxClosing) {
			if (openStack.length > 0) {
				const openToken = openStack.pop()!;
				matchedClosingByOpen.set(openToken, token);
			}
		} else if (token.data.isBox) {
			openStack.push(token);
		}
	}

	const changes: TextChangeSpec[] = [];
	const closeTag = serializeArrowBoxClosingTag(sanitizedNewId);

	if (start) {
		const preservedOpacity =
			updatedStart.opacity !== undefined
				? updatedStart.opacity
				: start.data.opacity > 0 && start.data.opacity < 1
					? start.data.opacity
					: undefined;

		let serializedStart = serializeArrowStartTag(
			{
				...updatedStart,
				identifier: sanitizedNewId,
				opacity: preservedOpacity
			},
			defaultOrientation
		);

		if (newIsBox && !matchedClosingByOpen.has(start)) {
			serializedStart += closeTag;
		}

		if (serializedStart !== start.raw) {
			changes.push({
				from: start.from,
				to: start.to,
				insert: serializedStart
			});
		}
	}

	for (const end of ends) {
		const endBoxColor =
			end.data.boxColor ?? (end.data.isStart ? end.data.color : undefined);
		let serializedEnd = serializeArrowEndTag({
			identifier: sanitizedNewId,
			isBox: newIsBox,
			arrowArrowhead: end.data.arrowArrowhead,
			boxColor: endBoxColor
		});

		if (newIsBox && !matchedClosingByOpen.has(end)) {
			serializedEnd += closeTag;
		}

		if (serializedEnd !== end.raw) {
			changes.push({
				from: end.from,
				to: end.to,
				insert: serializedEnd
			});
		}
	}

	for (const closing of boxClosings) {
		const insert = newIsBox ? closeTag : "";
		if (insert !== closing.raw) {
			changes.push({
				from: closing.from,
				to: closing.to,
				insert
			});
		}
	}

	changes.sort((a, b) => a.from - b.from);
	if (changes.length === 0) return changes;

	// Post-mutation classification verification (AC06)
	try {
		const previewDocText = applyTextChanges(docText, changes);
		const postSnap = analyzeDocumentSnapshot(previewDocText, options);
		if (isRename && !postSnap.inventoryComplete) {
			return [];
		}
		if (
			postSnap.uncertainArrowIds.has(sanitizedNewId) ||
			!postSnap.tokens.some((t) => t.data.identifier === sanitizedNewId)
		) {
			return [];
		}
	} catch {
		return [];
	}

	return changes;
}

export function buildDeleteArrowChanges(
	docText: string,
	targetId: string,
	options?: AnalysisOptions & { precomputedSnapshot?: DocumentAnalysisSnapshot }
): TextChangeSpec[] {
	if (!targetId) return [];

	const snapshot = options?.precomputedSnapshot ?? analyzeDocumentSnapshot(docText, options);
	if (!snapshot.inventoryComplete || snapshot.uncertainArrowIds.has(targetId)) {
		return [];
	}
	const targetTokens = snapshot.tokens.filter((t) => t.data.identifier === targetId);
	if (targetTokens.length === 0) return [];

	const rawRanges: Array<{ from: number; to: number; cleanSpaces: boolean }> = [];

	for (const token of targetTokens) {
		let from = token.from;
		let to = token.to;
		const isBoxTag = Boolean(token.data.isBox || token.data.isBoxClosing);

		if (!isBoxTag) {
			const prevChar = from > 0 ? docText[from - 1] : "";
			const nextChar = to < docText.length ? docText[to] : "";

			if (prevChar === " " && nextChar === " ") {
				// Collapse one space so no redundant double space remains
				to += 1;
			} else if (
				prevChar === " " &&
				(to === docText.length || nextChar === "\n" || nextChar === "\r")
			) {
				// Remove trailing space before EOL/EOF, but never eat leading line indentation
				const charBeforeSpace = from >= 2 ? docText[from - 2] : "\n";
				if (
					charBeforeSpace !== "\n" &&
					charBeforeSpace !== "\r" &&
					charBeforeSpace !== " " &&
					charBeforeSpace !== "\t"
				) {
					from -= 1;
				}
			} else if (
				(from === 0 || prevChar === "\n" || prevChar === "\r") &&
				nextChar === " "
			) {
				// Remove leading space when tag starts a line
				to += 1;
			}
		}

		rawRanges.push({ from, to, cleanSpaces: !isBoxTag });
	}

	rawRanges.sort((a, b) => a.from - b.from || a.to - b.to);

	// Merge overlapping or touching deletion ranges (e.g. adjacent non-box tags or empty box pairs)
	const merged: Array<{ from: number; to: number; cleanSpaces: boolean; mergedCount: number }> = [];
	for (const range of rawRanges) {
		const prev = merged[merged.length - 1];
		if (prev && range.from <= prev.to) {
			prev.to = Math.max(prev.to, range.to);
			prev.cleanSpaces = prev.cleanSpaces || range.cleanSpaces;
			prev.mergedCount += 1;
		} else {
			merged.push({ ...range, mergedCount: 1 });
		}
	}

	// Final space cleanup on merged ranges (handles e.g. empty box `{a1|box}{/a1}` or adjacent tags)
	for (let idx = 0; idx < merged.length; idx++) {
		const range = merged[idx];
		if (!range.cleanSpaces && range.mergedCount < 2) continue;

		const prevChar = range.from > 0 ? docText[range.from - 1] : "";
		const nextChar = range.to < docText.length ? docText[range.to] : "";
		const nextRangeFrom = idx + 1 < merged.length ? merged[idx + 1].from : docText.length;

		if (prevChar === " " && nextChar === " " && range.to + 1 <= nextRangeFrom) {
			range.to += 1;
		} else if (
			prevChar === " " &&
			(range.to === docText.length || nextChar === "\n" || nextChar === "\r")
		) {
			const prevRangeTo = idx > 0 ? merged[idx - 1].to : 0;
			const charBeforeSpace = range.from >= 2 ? docText[range.from - 2] : "\n";
			if (
				range.from - 1 >= prevRangeTo &&
				charBeforeSpace !== "\n" &&
				charBeforeSpace !== "\r" &&
				charBeforeSpace !== " " &&
				charBeforeSpace !== "\t"
			) {
				range.from -= 1;
			}
		}
	}

	const deletedPreview = merged.map(({ from, to }) => ({ from, to, insert: "" }));
	if (deletedPreview.length === 0) return [];

	// Pre-dispatch post-mutation safety check
	try {
		const previewDoc = applyTextChanges(docText, deletedPreview);
		const postSnap = analyzeDocumentSnapshot(previewDoc, options);
		if (
			!postSnap.inventoryComplete ||
			postSnap.uncertainArrowIds.has(targetId) ||
			postSnap.tokens.some((t) => t.data.identifier === targetId)
		) {
			return [];
		}
	} catch {
		return [];
	}

	return deletedPreview;
}

export function allocateNextArrowIdFromInventory(ids: ReadonlySet<string>): string {
	let n = 1;
	while (ids.has(`a${n}`)) {
		n++;
	}
	return `a${n}`;
}

export function allocateNextArrowIdFromSnapshot(
	snapshot: DocumentAnalysisSnapshot
): string | null {
	if (!snapshot.inventoryComplete) {
		return null;
	}
	return allocateNextArrowIdFromInventory(snapshot.lexicalIdInventory);
}

export function allocateNextArrowId(docText: string): string {
	const snapshot = analyzeDocumentSnapshot(docText);
	return allocateNextArrowIdFromInventory(snapshot.lexicalIdInventory);
}

export function validateConnectRange(
	docText: string,
	range: ConnectTextRange,
	options: {
		isBox: boolean;
		extraExcluded?: boolean;
		tokens?: DocumentArrowToken[];
		excludedRanges?: ExcludedMarkdownRange[];
		snapshot?: DocumentAnalysisSnapshot;
	}
): ConnectValidationResult {
	const { from, to } = range;
	if (
		!Number.isInteger(from) ||
		!Number.isInteger(to) ||
		from < 0 ||
		to < from ||
		to > docText.length
	) {
		return {
			ok: false,
			reason: "invalid-range",
			message: "Selection range is out of bounds."
		};
	}

	const selected = docText.slice(from, to);
	if (from === to || selected.trim().length === 0) {
		return {
			ok: false,
			reason: "empty-selection",
			message: "Select non-empty text before connecting."
		};
	}

	if (options.isBox && (selected.includes("\n") || selected.includes("\r"))) {
		return {
			ok: false,
			reason: "multiline-box",
			message: "Box connections cannot span multiple lines. Choose a single-line span or non-box preset."
		};
	}

	const snapshot = options.snapshot ?? analyzeDocumentSnapshot(docText);
	const customExcluded =
		options.excludedRanges !== undefined &&
		options.excludedRanges !== snapshot.excludedRanges &&
		isRangeInExcludedMarkdown(docText, from, to, options.excludedRanges);

	if (
		Boolean(options.extraExcluded) ||
		customExcluded ||
		isRangeInUnsafeMarkdown(docText, from, to, snapshot)
	) {
		return {
			ok: false,
			reason: "excluded-context",
			message: "Cannot create arrows inside code blocks, inline code, math, ambiguous, or unverified contexts."
		};
	}

	const tokens = options.tokens ?? snapshot.tokens;
	for (const token of tokens) {
		if (from < token.to && to > token.from) {
			return {
				ok: false,
				reason: "overlaps-existing-token",
				message: "Selection overlaps an existing arrow tag."
			};
		}
	}

	if (options.isBox && (selected.includes("{") || selected.includes("}"))) {
		return {
			ok: false,
			reason: "contains-reserved-braces",
			message: "Box selection cannot contain literal '{' or '}' characters."
		};
	}

	return { ok: true };
}

export function buildConnectArrowChanges(
	docText: string,
	params: ConnectArrowParams,
	options?: AnalysisOptions & { precomputedSnapshot?: DocumentAnalysisSnapshot }
): BuildConnectArrowResult {
	const { source, target, style } = params;
	const isBox = Boolean(style.arrowType && style.arrowType.toLowerCase().includes(BOX));
	const snapshot =
		params.precomputedSnapshot ??
		options?.precomputedSnapshot ??
		analyzeDocumentSnapshot(docText, options);

	if (!snapshot.inventoryComplete) {
		return {
			ok: false,
			reason: "excluded-context",
			message: "Cannot safely allocate or connect arrows because document ID inventory is incomplete."
		};
	}

	const sourceValidation = validateConnectRange(docText, source, {
		isBox,
		extraExcluded: params.sourceExcluded,
		tokens: snapshot.tokens,
		excludedRanges: snapshot.excludedRanges,
		snapshot
	});
	if (!sourceValidation.ok) {
		return {
			ok: false,
			reason: sourceValidation.reason ?? "invalid-range",
			message: sourceValidation.message ?? "Invalid source selection."
		};
	}

	const targetValidation = validateConnectRange(docText, target, {
		isBox,
		extraExcluded: params.targetExcluded,
		tokens: snapshot.tokens,
		excludedRanges: snapshot.excludedRanges,
		snapshot
	});
	if (!targetValidation.ok) {
		return {
			ok: false,
			reason: targetValidation.reason ?? "invalid-range",
			message: targetValidation.message ?? "Invalid target selection."
		};
	}

	if (source.from < target.to && target.from < source.to) {
		return {
			ok: false,
			reason: "source-target-overlap",
			message: "Target selection overlaps the source selection."
		};
	}

	let arrowId: string;
	const reservedIds = snapshot.lexicalIdInventory;
	if (params.identifier !== undefined) {
		const trimmed = params.identifier.trim();
		if (!trimmed || trimmed.includes("{") || trimmed.includes("}") || trimmed.includes("|")) {
			return {
				ok: false,
				reason: "invalid-id",
				message: "Arrow ID cannot be empty or contain '{', '}', or '|'."
			};
		}
		if (reservedIds.has(trimmed) || snapshot.uncertainArrowIds.has(trimmed)) {
			return {
				ok: false,
				reason: "duplicate-id",
				message: `Arrow ID "${trimmed}" already exists or is reserved in this note.`
			};
		}
		arrowId = trimmed;
	} else {
		const allocated = allocateNextArrowIdFromSnapshot(snapshot);
		if (!allocated) {
			return {
				ok: false,
				reason: "excluded-context",
				message: "Cannot allocate arrow ID because document ID inventory is incomplete."
			};
		}
		arrowId = allocated;
	}

	const startTag = serializeArrowStartTag(
		{
			identifier: arrowId,
			color: style.color,
			boxColor: isBox ? style.boxColor : undefined,
			type: style.arrowType,
			isBox,
			lineStyle: style.lineStyle,
			arrowArrowhead: style.arrowhead === "double" ? ARROW : undefined,
			labelOrientation: style.labelOrientation
		},
		style.defaultLabelOrientation
	);

	const endTag = serializeArrowEndTag({
		identifier: arrowId,
		isBox
	});

	let builtChanges: TextChangeSpec[];
	if (isBox) {
		const closeTag = serializeArrowBoxClosingTag(arrowId);
		const insertions: Array<{ pos: number; order: number; text: string }> = [
			{ pos: source.from, order: 1, text: startTag },
			{ pos: source.to, order: 0, text: closeTag },
			{ pos: target.from, order: 1, text: endTag },
			{ pos: target.to, order: 0, text: closeTag }
		];

		insertions.sort((a, b) => a.pos - b.pos || a.order - b.order);

		const merged: TextChangeSpec[] = [];
		for (const item of insertions) {
			const prev = merged[merged.length - 1];
			if (prev && prev.from === item.pos) {
				prev.insert += item.text;
			} else {
				merged.push({
					from: item.pos,
					to: item.pos,
					insert: item.text
				});
			}
		}

		builtChanges = merged;
	} else {
		builtChanges = [
			{ from: source.to, to: source.to, insert: ` ${startTag}` },
			{ from: target.to, to: target.to, insert: ` ${endTag}` }
		].sort((a, b) => a.from - b.from);
	}

	// Pre-dispatch post-mutation safety check (AC06)
	try {
		const previewDoc = applyTextChanges(docText, builtChanges);
		const postSnap = analyzeDocumentSnapshot(previewDoc, options);
		if (!postSnap.inventoryComplete || postSnap.uncertainArrowIds.has(arrowId)) {
			return {
				ok: false,
				reason: "excluded-context",
				message: "Simulated post-mutation safety check failed; aborted without changes."
			};
		}
		const newTokens = postSnap.tokens.filter((t) => t.data.identifier === arrowId);
		const expectedTokenCount = isBox ? 4 : 2;
		if (newTokens.length !== expectedTokenCount) {
			return {
				ok: false,
				reason: "excluded-context",
				message: "Created tags could not be verified safely after edit; aborted without changes."
			};
		}
	} catch {
		return {
			ok: false,
			reason: "excluded-context",
			message: "Simulated post-mutation safety check threw; aborted without changes."
		};
	}

	return {
		ok: true,
		arrowId,
		isBox,
		changes: builtChanges
	};
}

export interface BuildQuickInsertParams {
	role: "start" | "end";
	selectionFrom: number;
	selectionTo: number;
	arrowId?: string;
	isBox: boolean;
	style?: ArrowStartTagInput;
	endArrowhead?: string;
	defaultLabelOrientation?: LabelOrientation;
	extraExcluded?: boolean;
	precomputedSnapshot?: DocumentAnalysisSnapshot;
}

export type BuildQuickInsertResult =
	| {
			ok: true;
			arrowId: string;
			isBox: boolean;
			changes: TextChangeSpec[];
			selectionAfterDispatch: { anchor: number; head?: number };
	  }
	| {
			ok: false;
			reason: ConnectValidationReason | "no-matching-start";
			message: string;
	  };

export function buildQuickInsertArrowChanges(
	docText: string,
	params: BuildQuickInsertParams,
	options?: AnalysisOptions
): BuildQuickInsertResult {
	const { role, selectionFrom: from, selectionTo: to, isBox } = params;
	if (
		!Number.isInteger(from) ||
		!Number.isInteger(to) ||
		from < 0 ||
		to < from ||
		to > docText.length
	) {
		return {
			ok: false,
			reason: "invalid-range",
			message: "Selection range is out of bounds."
		};
	}

	const snapshot = params.precomputedSnapshot ?? analyzeDocumentSnapshot(docText, options);
	if (!snapshot.inventoryComplete) {
		return {
			ok: false,
			reason: "excluded-context",
			message: "Cannot safely insert arrow tags because document ID inventory is incomplete."
		};
	}

	if (params.extraExcluded || isRangeInUnsafeMarkdown(docText, from, to, snapshot)) {
		return {
			ok: false,
			reason: "excluded-context",
			message: "Cannot insert arrow tags inside excluded, ambiguous, or unverified Markdown."
		};
	}

	if (from === to) {
		if (snapshot.tokens.some((t) => from > t.from && from < t.to)) {
			return {
				ok: false,
				reason: "overlaps-existing-token",
				message: "Cursor is inside an existing arrow tag."
			};
		}
	} else {
		const selected = docText.slice(from, to);
		if (selected.trim().length === 0) {
			return {
				ok: false,
				reason: "empty-selection",
				message: "Selection cannot be whitespace-only."
			};
		}
		if (snapshot.tokens.some((t) => from < t.to && to > t.from)) {
			return {
				ok: false,
				reason: "overlaps-existing-token",
				message: "Selection overlaps an existing arrow tag."
			};
		}
		if (isBox && (selected.includes("\n") || selected.includes("\r"))) {
			return {
				ok: false,
				reason: "multiline-box",
				message: "Box tags cannot wrap across multiple lines."
			};
		}
		if (isBox && (selected.includes("{") || selected.includes("}"))) {
			return {
				ok: false,
				reason: "contains-reserved-braces",
				message: "Box selection cannot contain literal '{' or '}' characters."
			};
		}
	}

	let arrowId = "";
	const rawExplicit = params.arrowId?.trim() ?? "";
	if (role === "start") {
		if (rawExplicit) {
			if (rawExplicit.includes("{") || rawExplicit.includes("}") || rawExplicit.includes("|")) {
				return {
					ok: false,
					reason: "invalid-id",
					message: "Arrow ID cannot contain '{', '}', or '|'."
				};
			}
			if (
				snapshot.lexicalIdInventory.has(rawExplicit) ||
				snapshot.uncertainArrowIds.has(rawExplicit)
			) {
				return {
					ok: false,
					reason: "duplicate-id",
					message: `Arrow ID "${rawExplicit}" already exists or is reserved in this note.`
				};
			}
			arrowId = rawExplicit;
		} else {
			const allocated = allocateNextArrowIdFromSnapshot(snapshot);
			if (!allocated) {
				return {
					ok: false,
					reason: "excluded-context",
					message: "Cannot allocate arrow ID because document ID inventory is incomplete."
				};
			}
			arrowId = allocated;
		}
	} else {
		if (!rawExplicit || rawExplicit.includes("{") || rawExplicit.includes("}") || rawExplicit.includes("|")) {
			return {
				ok: false,
				reason: "invalid-id",
				message: "Target arrow ID cannot be empty or contain '{', '}', or '|'."
			};
		}
		if (snapshot.uncertainArrowIds.has(rawExplicit)) {
			return {
				ok: false,
				reason: "duplicate-id",
				message: `Arrow ID "${rawExplicit}" is currently ambiguous or unverified in this note.`
			};
		}
		if (
			snapshot.lexicalIdInventory.has(rawExplicit) &&
			!snapshot.tokens.some((t) => t.data.identifier === rawExplicit)
		) {
			return {
				ok: false,
				reason: "duplicate-id",
				message: `Arrow ID "${rawExplicit}" conflicts with an existing excluded/reserved identifier.`
			};
		}
		arrowId = rawExplicit;
	}

	const openTag =
		role === "start"
			? serializeArrowStartTag(
					{
						...(params.style ?? {}),
						identifier: arrowId,
						isBox
					},
					params.defaultLabelOrientation
				)
			: serializeArrowEndTag({
					identifier: arrowId,
					isBox,
					arrowArrowhead: params.endArrowhead
				});

	let changes: TextChangeSpec[];
	let selectionAfterDispatch: { anchor: number; head?: number };
	if (isBox) {
		const closeTag = serializeArrowBoxClosingTag(arrowId);
		if (from < to) {
			changes = [
				{ from, to: from, insert: openTag },
				{ from: to, to, insert: closeTag }
			];
			selectionAfterDispatch = {
				anchor: from + openTag.length,
				head: to + openTag.length
			};
		} else {
			changes = [{ from, to: from, insert: `${openTag}${closeTag}` }];
			selectionAfterDispatch = {
				anchor: from + openTag.length
			};
		}
	} else {
		const insert = from < to ? ` ${openTag}` : openTag;
		changes = [{ from: to, to, insert }];
		selectionAfterDispatch = {
			anchor: to + insert.length
		};
	}

	const beforeTokensForId = snapshot.tokens.filter((t) => t.data.identifier === arrowId);
	const expectedDelta = isBox ? 2 : 1;
	try {
		const previewDoc = applyTextChanges(docText, changes);
		const postSnap = analyzeDocumentSnapshot(previewDoc, options);
		if (!postSnap.inventoryComplete || postSnap.uncertainArrowIds.has(arrowId)) {
			return {
				ok: false,
				reason: "excluded-context",
				message: "Simulated post-mutation safety check failed; aborted without changes."
			};
		}
		const afterTokensForId = postSnap.tokens.filter((t) => t.data.identifier === arrowId);
		if (afterTokensForId.length !== beforeTokensForId.length + expectedDelta) {
			return {
				ok: false,
				reason: "excluded-context",
				message: "Inserted arrow tag could not be verified safely after edit; aborted."
			};
		}
	} catch {
		return {
			ok: false,
			reason: "excluded-context",
			message: "Simulated post-mutation safety check threw; aborted without changes."
		};
	}

	return {
		ok: true,
		arrowId,
		isBox,
		changes,
		selectionAfterDispatch
	};
}

export interface BuildInsertMatchingEndParams {
	selectionFrom: number;
	selectionTo: number;
	preferredArrowId?: string | null;
	extraExcluded?: boolean;
	precomputedSnapshot?: DocumentAnalysisSnapshot;
}

export function buildInsertMatchingEndChanges(
	docText: string,
	params: BuildInsertMatchingEndParams,
	options?: AnalysisOptions
): BuildQuickInsertResult {
	const snapshot = params.precomputedSnapshot ?? analyzeDocumentSnapshot(docText, options);
	if (!snapshot.inventoryComplete) {
		return {
			ok: false,
			reason: "excluded-context",
			message: "Cannot insert matching arrow end because document ID inventory is incomplete."
		};
	}

	const safeStarts = snapshot.diagnosticsReport.groups.filter(
		(g) => g.start !== null && !snapshot.uncertainArrowIds.has(g.arrowId)
	);
	if (safeStarts.length === 0) {
		return {
			ok: false,
			reason: "no-matching-start",
			message: "No verified arrow start found in this note. Run 'Insert arrow (Quick Insert)' first."
		};
	}

	const pendingStarts = safeStarts.filter(
		(g) => g.ends.length === 0 && g.duplicateStarts.length === 0
	);
	const preferred = params.preferredArrowId ?? null;
	let chosenGroup: ResolvedConnectionGroup | undefined;

	if (preferred) {
		chosenGroup = pendingStarts.find((g) => g.arrowId === preferred);
	}
	if (!chosenGroup && pendingStarts.length > 0) {
		chosenGroup = pendingStarts[pendingStarts.length - 1];
	}
	if (!chosenGroup && preferred) {
		chosenGroup = safeStarts.find((g) => g.arrowId === preferred);
	}
	if (!chosenGroup) {
		chosenGroup = safeStarts[safeStarts.length - 1];
	}

	return buildQuickInsertArrowChanges(
		docText,
		{
			role: "end",
			selectionFrom: params.selectionFrom,
			selectionTo: params.selectionTo,
			arrowId: chosenGroup.arrowId,
			isBox: Boolean(chosenGroup.start!.data.isBox),
			extraExcluded: params.extraExcluded,
			precomputedSnapshot: snapshot
		},
		options
	);
}

// ============================================================================
// Phase 2: Two-Tier Identity, Diagnostics Analyzer & Lossless Mutation Ops
// ============================================================================

function mergeSortedTokens(
	a: readonly DocumentArrowToken[],
	b: readonly DocumentArrowToken[]
): DocumentArrowToken[] {
	if (b.length === 0) return [...a];
	if (a.length === 0) return [...b];
	const out: DocumentArrowToken[] = [];
	let ia = 0;
	let ib = 0;
	while (ia < a.length || ib < b.length) {
		if (ib >= b.length || (ia < a.length && a[ia].from <= b[ib].from)) {
			out.push(a[ia++]);
		} else {
			out.push(b[ib++]);
		}
	}
	return out;
}

function compareDiagnosticCodesAscii(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

function buildBoundedDiagnosticsReport(
	tokens: readonly DocumentArrowToken[],
	docText: string,
	info: MarkdownBlockInfo,
	budget: WorkBudget,
	precomputedPairing?: BoxPairingResult
): { report: StructuralDiagnosticsReport; ok: boolean } {
	const paired = precomputedPairing
		? { result: precomputedPairing, ok: true }
		: pairBoxTokensWithinBlocksInternal(tokens, docText, info, budget);
	if (!paired.ok) {
		return {
			report: { groups: [], diagnostics: [], tokenCount: 0 },
			ok: false
		};
	}
	const pairing = paired.result;

	const tokenCount = tokens.length;
	if (tokenCount === 0) {
		if (!budget.charge("rangesTokens", 1)) {
			return {
				report: { groups: [], diagnostics: [], tokenCount: 0 },
				ok: false
			};
		}
		return {
			report: { groups: [], diagnostics: [], tokenCount: 0 },
			ok: true
		};
	}

	const lineStarts = info.lineStarts;
	const logL = Math.max(1, Math.ceil(Math.log2(lineStarts.length + 2)));
	const useLinearCursor = tokenCount * logL > lineStarts.length;
	const pass1Cost =
		tokenCount * 4 + (useLinearCursor ? lineStarts.length + tokenCount : tokenCount * logL);
	if (!budget.charge("rangesTokens", pass1Cost)) {
		return {
			report: { groups: [], diagnostics: [], tokenCount: 0 },
			ok: false
		};
	}

	const tokenOrdinalMap = new Map<DocumentArrowToken, number>();
	const lineByOrdinal = new Int32Array(tokenCount);
	const tokenOrderById = new Map<
		string,
		{
			startTokens: DocumentArrowToken[];
			endTokens: DocumentArrowToken[];
		}
	>();

	let lineCursor = 0;
	let lastFrom = -1;
	let isSortedAsc = true;

	for (let ordinal = 0; ordinal < tokenCount; ordinal++) {
		const token = tokens[ordinal];
		tokenOrdinalMap.set(token, ordinal);
		if (token.from < lastFrom) isSortedAsc = false;
		lastFrom = token.from;

		if (isSortedAsc && useLinearCursor) {
			while (lineCursor + 1 < lineStarts.length && lineStarts[lineCursor + 1] <= token.from) {
				lineCursor += 1;
			}
			lineByOrdinal[ordinal] = lineCursor + 1;
		} else {
			lineByOrdinal[ordinal] = lineIndexAtOffset(lineStarts, token.from) + 1;
		}

		const id = token.data.identifier;
		if (!id) continue;
		let bucket = tokenOrderById.get(id);
		if (!bucket) {
			bucket = { startTokens: [], endTokens: [] };
			tokenOrderById.set(id, bucket);
		}
		if (!token.data.isBoxClosing) {
			if (token.data.isStart) {
				bucket.startTokens.push(token);
			} else {
				bucket.endTokens.push(token);
			}
		}
	}

	const getTokenLine = (tok: DocumentArrowToken): number => {
		const ord = tokenOrdinalMap.get(tok);
		if (ord !== undefined) return lineByOrdinal[ord];
		return lineIndexAtOffset(lineStarts, tok.from) + 1;
	};

	const groupBuildCost = tokenOrderById.size * 4 + tokenCount * 14;
	if (!budget.charge("rangesTokens", groupBuildCost)) {
		return {
			report: { groups: [], diagnostics: [], tokenCount: 0 },
			ok: false
		};
	}

	const diagsByOrdinal: Array<StructuralDiagnostic[] | undefined> = new Array(tokenCount);
	const extraDiags: StructuralDiagnostic[] = [];
	let totalDiagCount = 0;

	const pushDiagForToken = (tok: DocumentArrowToken, diag: StructuralDiagnostic) => {
		totalDiagCount += 1;
		const ord = tokenOrdinalMap.get(tok);
		if (ord !== undefined && isSortedAsc) {
			let slot = diagsByOrdinal[ord];
			if (!slot) {
				slot = [];
				diagsByOrdinal[ord] = slot;
			}
			slot.push(diag);
		} else {
			extraDiags.push(diag);
		}
	};

	const idsWithBoxError = new Set<string>();
	const unclosedSet = new Set(pairing.unclosedOpens);

	for (const open of pairing.unclosedOpens) {
		const id = open.data.identifier;
		idsWithBoxError.add(id);
		const line = getTokenLine(open);
		pushDiagForToken(open, {
			id: `unclosed-box:${id}:${open.from}`,
			code: "unclosed-box",
			arrowId: id,
			severity: "error",
			line,
			from: open.from,
			to: open.to,
			tokens: [toTokenAnchorSnapshot(open)],
			ambiguous: pairing.ambiguousTokens.has(open),
			message: `Line ${line}: Box opening "${open.raw}" is missing "{/${id}}" in this block.`
		});
	}

	for (const closing of pairing.strayClosings) {
		const id = closing.data.identifier;
		idsWithBoxError.add(id);
		const line = getTokenLine(closing);
		pushDiagForToken(closing, {
			id: `stray-box-closing:${id}:${closing.from}`,
			code: "stray-box-closing",
			arrowId: id,
			severity: "error",
			line,
			from: closing.from,
			to: closing.to,
			tokens: [toTokenAnchorSnapshot(closing)],
			message: `Line ${line}: Unmatched closing tag "${closing.raw}".`
		});
	}

	for (const pair of pairing.emptyBoxPairs) {
		const id = pair.open.data.identifier;
		const line = getTokenLine(pair.open);
		pushDiagForToken(pair.open, {
			id: `empty-box:${id}:${pair.open.from}`,
			code: "empty-box",
			arrowId: id,
			severity: "warning",
			line,
			from: pair.open.from,
			to: pair.close.to,
			tokens: [toTokenAnchorSnapshot(pair.open), toTokenAnchorSnapshot(pair.close)],
			emptyInnerRange: { from: pair.open.to, to: pair.close.from },
			message: `Line ${line}: Box "${id}" wraps empty text.`
		});
	}

	const groups: ResolvedConnectionGroup[] = [];

	for (const [id, bucket] of tokenOrderById.entries()) {
		const canonicalStart = bucket.startTokens.length > 0 ? bucket.startTokens[0] : null;
		const extraStarts = bucket.startTokens.length > 1 ? bucket.startTokens.slice(1) : [];
		const combinedEnds =
			extraStarts.length === 0
				? bucket.endTokens
				: isSortedAsc
					? mergeSortedTokens(bucket.endTokens, extraStarts)
					: [...bucket.endTokens, ...extraStarts].sort((a, b) => a.from - b.from);

		const startClose = canonicalStart ? pairing.pairs.get(canonicalStart) ?? null : null;
		const ends: ResolvedBranchEntry[] = combinedEnds.map((endTok, branchOrdinal) => ({
			open: endTok,
			close: pairing.pairs.get(endTok) ?? null,
			branchOrdinal
		}));

		let groupHasError = idsWithBoxError.has(id);

		if (bucket.startTokens.length >= 2) {
			groupHasError = true;
			const firstStart = bucket.startTokens[0];
			const line = getTokenLine(firstStart);
			const linesSummary = bucket.startTokens.map((t) => `L${getTokenLine(t)}`).join(", ");
			pushDiagForToken(firstStart, {
				id: `duplicate-start:${id}:${firstStart.from}`,
				code: "duplicate-start",
				arrowId: id,
				severity: "error",
				line,
				from: firstStart.from,
				to: firstStart.to,
				tokens: bucket.startTokens.map(toTokenAnchorSnapshot),
				relatedEndCount: bucket.endTokens.length,
				message: `Duplicate source tags for "${id}" (${linesSummary}; ${bucket.endTokens.length} destination tag(s)).`
			});
		}

		if (canonicalStart === null && bucket.endTokens.length > 0) {
			groupHasError = true;
			const firstEnd = bucket.endTokens[0];
			const line = getTokenLine(firstEnd);
			const linesSummary = bucket.endTokens.map((t) => `L${getTokenLine(t)}`).join(", ");
			pushDiagForToken(firstEnd, {
				id: `orphan-end:${id}:${firstEnd.from}`,
				code: "orphan-end",
				arrowId: id,
				severity: "error",
				line,
				from: firstEnd.from,
				to: firstEnd.to,
				tokens: bucket.endTokens.map(toTokenAnchorSnapshot),
				relatedEndCount: bucket.endTokens.length,
				message: `${bucket.endTokens.length} orphan destination tag(s) for "${id}" (${linesSummary}) with no source.`
			});
		} else if (
			bucket.startTokens.length === 1 &&
			bucket.endTokens.length === 0 &&
			!idsWithBoxError.has(id) &&
			canonicalStart !== null &&
			!unclosedSet.has(canonicalStart)
		) {
			groupHasError = true;
			const line = getTokenLine(canonicalStart);
			pushDiagForToken(canonicalStart, {
				id: `unpaired-start:${id}:${canonicalStart.from}`,
				code: "unpaired-start",
				arrowId: id,
				severity: "warning",
				line,
				from: canonicalStart.from,
				to: canonicalStart.to,
				tokens: [toTokenAnchorSnapshot(canonicalStart)],
				relatedEndCount: 0,
				message: `Line ${line}: "${id}" has a source but no destination.`
			});
		}

		groups.push({
			arrowId: id,
			start: canonicalStart,
			startClose,
			ends,
			duplicateStarts: bucket.startTokens.length >= 2 ? [...bucket.startTokens] : [],
			hasErrors: groupHasError
		});
	}

	const diagnostics: StructuralDiagnostic[] = [];
	if (isSortedAsc && extraDiags.length === 0) {
		if (!budget.charge("rangesTokens", tokenCount + totalDiagCount * 2)) {
			return {
				report: { groups: [], diagnostics: [], tokenCount: 0 },
				ok: false
			};
		}
		for (let ordinal = 0; ordinal < tokenCount; ordinal++) {
			const slot = diagsByOrdinal[ordinal];
			if (!slot) continue;
			if (slot.length > 1) {
				slot.sort((a, b) => a.from - b.from || compareDiagnosticCodesAscii(a.code, b.code));
			}
			for (let k = 0; k < slot.length; k++) {
				diagnostics.push(slot[k]);
			}
		}
	} else {
		const sortCost =
			totalDiagCount * Math.max(2, Math.ceil(Math.log2(totalDiagCount + 2))) +
			totalDiagCount * 2 +
			extraDiags.length;
		if (!budget.charge("rangesTokens", sortCost)) {
			return {
				report: { groups: [], diagnostics: [], tokenCount: 0 },
				ok: false
			};
		}
		for (let ordinal = 0; ordinal < tokenCount; ordinal++) {
			const slot = diagsByOrdinal[ordinal];
			if (slot) diagnostics.push(...slot);
		}
		diagnostics.push(...extraDiags);
		diagnostics.sort((a, b) => a.from - b.from || compareDiagnosticCodesAscii(a.code, b.code));
	}

	return {
		report: {
			groups,
			diagnostics,
			tokenCount
		},
		ok: true
	};
}

export function analyzeDocumentArrowsFromTokens(
	tokens: readonly DocumentArrowToken[],
	docText: string,
	blockInfo?: MarkdownBlockInfo,
	options?: AnalysisOptions
): StructuralDiagnosticsReport {
	const budget = new WorkBudget(docText.length, options?.workBudgetOverride, options?.stageWorkCaps);
	const info = blockInfo ?? analyzeExcludedMarkdown(docText);
	budget.setStage("relationshipDiagnostics");
	const built = buildBoundedDiagnosticsReport(tokens, docText, info, budget);
	if (!built.ok || budget.exhausted) {
		budget.enterTermination();
		budget.chargeTermination(Math.max(1, docText.length > 0 ? 4 : 1));
		return {
			groups: [],
			diagnostics: [],
			tokenCount: 0,
			work: budget.toMetrics()
		};
	}
	budget.chargeTermination(4);
	built.report.work = budget.toMetrics();
	return built.report;
}

export function analyzeDocumentArrows(
	docText: string,
	options?: AnalysisOptions
): StructuralDiagnosticsReport {
	return analyzeDocumentSnapshot(docText, options).diagnosticsReport;
}

export function getVisibleDiagnostics(
	report: StructuralDiagnosticsReport,
	cursorFrom: number,
	cursorTo: number,
	hasFocus: boolean
): StructuralDiagnostic[] {
	if (!hasFocus || report.diagnostics.length === 0) {
		return [...report.diagnostics];
	}

	const selFrom = Math.min(cursorFrom, cursorTo);
	const selTo = Math.max(cursorFrom, cursorTo);

	return report.diagnostics.filter((diag) => {
		if (diag.code !== "empty-box" || !diag.emptyInnerRange) {
			return true;
		}
		const insideEmptyBox =
			selFrom >= diag.emptyInnerRange.from && selTo <= diag.emptyInnerRange.to;
		return !insideEmptyBox;
	});
}

export function resolveGroupBranchRefs(
	docText: string,
	arrowId: string,
	documentId: string,
	docRevision: number,
	preScanned?: {
		tokens: readonly DocumentArrowToken[];
		blockInfo?: MarkdownBlockInfo;
		snapshot?: DocumentAnalysisSnapshot;
	}
): {
	group: ResolvedConnectionGroup | null;
	branches: SnapshotBranchRef[];
	valid: boolean;
} {
	const report = preScanned
		? (preScanned.snapshot?.diagnosticsReport ??
			analyzeDocumentArrowsFromTokens(preScanned.tokens, docText, preScanned.blockInfo))
		: analyzeDocumentSnapshot(docText).diagnosticsReport;
	const group = report.groups.find((g) => g.arrowId === arrowId) ?? null;
	if (!group || !group.start) {
		return { group, branches: [], valid: false };
	}

	const startOpen = toTokenAnchorSnapshot(group.start);
	const startClose = group.startClose ? toTokenAnchorSnapshot(group.startClose) : null;
	const startValid = !group.start.data.isBox || startClose !== null;

	const branches: SnapshotBranchRef[] = group.ends.map((entry) => ({
		documentId,
		docRevision,
		arrowId,
		branchOrdinal: entry.branchOrdinal,
		groupEndCount: group.ends.length,
		startOpen,
		startClose,
		endOpen: toTokenAnchorSnapshot(entry.open),
		endClose: entry.close ? toTokenAnchorSnapshot(entry.close) : null
	}));

	const allEndsPaired = group.ends.every((entry) => !entry.open.data.isBox || entry.close !== null);
	return {
		group,
		branches,
		valid:
			startValid &&
			allEndsPaired &&
			group.duplicateStarts.length === 0 &&
			group.ends.length > 0
	};
}

export function validateBranchRefAgainstDoc(
	docText: string,
	ref: SnapshotBranchRef,
	preScanned?: {
		tokens: readonly DocumentArrowToken[];
		blockInfo?: MarkdownBlockInfo;
		snapshot?: DocumentAnalysisSnapshot;
	}
): {
	valid: boolean;
	reason?: string;
	currentBranchOrdinal?: number;
	group?: ResolvedConnectionGroup;
} {
	const verifySnapshot = (snap: TokenAnchorSnapshot | null): boolean => {
		if (!snap) return true;
		if (snap.from < 0 || snap.to > docText.length || snap.from >= snap.to) return false;
		return docText.slice(snap.from, snap.to) === snap.raw;
	};

	if (
		!verifySnapshot(ref.startOpen) ||
		!verifySnapshot(ref.startClose) ||
		!verifySnapshot(ref.endOpen) ||
		!verifySnapshot(ref.endClose)
	) {
		return { valid: false, reason: "snapshot-text-mismatch" };
	}

	const report = preScanned
		? (preScanned.snapshot?.diagnosticsReport ??
			analyzeDocumentArrowsFromTokens(preScanned.tokens, docText, preScanned.blockInfo))
		: analyzeDocumentSnapshot(docText).diagnosticsReport;
	const group = report.groups.find((g) => g.arrowId === ref.arrowId);
	if (!group || !group.start) {
		return { valid: false, reason: "missing-group" };
	}
	if (group.duplicateStarts.length > 0) {
		return { valid: false, reason: "duplicate-start-present", group };
	}
	if (group.start.from !== ref.startOpen.from || group.start.to !== ref.startOpen.to) {
		return { valid: false, reason: "start-identity-mismatch", group };
	}
	const actualStartCloseFrom = group.startClose?.from ?? null;
	const expectedStartCloseFrom = ref.startClose?.from ?? null;
	if (actualStartCloseFrom !== expectedStartCloseFrom) {
		return { valid: false, reason: "start-close-mismatch", group };
	}

	const matchedBranch = group.ends.find(
		(e) =>
			e.open.from === ref.endOpen.from &&
			e.open.to === ref.endOpen.to &&
			e.open.raw === ref.endOpen.raw
	);
	if (!matchedBranch) {
		return { valid: false, reason: "end-identity-mismatch", group };
	}
	const actualEndCloseFrom = matchedBranch.close?.from ?? null;
	const expectedEndCloseFrom = ref.endClose?.from ?? null;
	if (actualEndCloseFrom !== expectedEndCloseFrom) {
		return { valid: false, reason: "end-close-mismatch", group };
	}
	if (matchedBranch.open.data.isBox && !matchedBranch.close) {
		return { valid: false, reason: "unclosed-box", group };
	}

	return {
		valid: true,
		currentBranchOrdinal: matchedBranch.branchOrdinal,
		group
	};
}

function snapEndpointOutOfRelocatedTokens(
	docText: string,
	rawFrom: number,
	rawTo: number,
	relocatedTokens: readonly TokenAnchorSnapshot[]
): { from: number; to: number } {
	let from = Math.max(0, Math.min(rawFrom, docText.length));
	let to = Math.max(from, Math.min(rawTo, docText.length));

	for (const tok of relocatedTokens) {
		if (from >= tok.from && from <= tok.to) {
			from = tok.to;
		}
		if (to >= tok.from && to <= tok.to) {
			to = tok.from;
		}
	}

	// Trim leading/trailing whitespace safely
	while (from < to && isWhitespace(docText[from])) {
		from++;
	}
	while (to > from && isWhitespace(docText[to - 1])) {
		to--;
	}

	return { from, to };
}

function rangesOverlapTokenSnapshot(
	from: number,
	to: number,
	snap: TokenAnchorSnapshot
): boolean {
	return from < snap.to && to > snap.from;
}

export function validateReconnectRange(
	docText: string,
	rawFrom: number,
	rawTo: number,
	relocatedTokens: readonly TokenAnchorSnapshot[],
	stationaryTokens: readonly TokenAnchorSnapshot[],
	isBox: boolean,
	options?: {
		excludedRanges?: ExcludedMarkdownRange[];
		extraExcluded?: boolean;
		tokens?: readonly DocumentArrowToken[];
		snapshot?: DocumentAnalysisSnapshot;
	}
): ValidateReconnectRangeResult {
	if (
		!Number.isInteger(rawFrom) ||
		!Number.isInteger(rawTo) ||
		rawFrom < 0 ||
		rawTo < rawFrom ||
		rawTo > docText.length
	) {
		return {
			ok: false,
			reason: "invalid-range",
			message: "Destination range is out of bounds."
		};
	}

	const { from, to } = snapEndpointOutOfRelocatedTokens(
		docText,
		rawFrom,
		rawTo,
		relocatedTokens
	);

	if (from >= to) {
		return {
			ok: false,
			reason: "empty-destination",
			message: isBox
				? "Select non-empty text for the box destination."
				: "Select non-empty destination text before reconnecting."
		};
	}

	// Strip relocated token substrings inside [from, to] to validate the author prose span
	let strippedProse = "";
	let scanCursor = from;
	const sortedRelocated = [...relocatedTokens].sort((a, b) => a.from - b.from);
	for (const tok of sortedRelocated) {
		if (tok.from >= scanCursor && tok.to <= to) {
			strippedProse += docText.slice(scanCursor, tok.from);
			scanCursor = tok.to;
		} else if (rangesOverlapTokenSnapshot(from, to, tok)) {
			return {
				ok: false,
				reason: "overlaps-existing-token",
				message: "Destination selection partially straddles an arrow tag."
			};
		}
	}
	strippedProse += docText.slice(scanCursor, to);

	if (strippedProse.trim().length === 0) {
		return {
			ok: false,
			reason: "empty-destination",
			message: "Select non-empty text before confirming reconnect."
		};
	}

	if (strippedProse.includes("\n") || strippedProse.includes("\r")) {
		return {
			ok: false,
			reason: "multiline-box",
			message: "Destination selection must stay within a single line."
		};
	}

	const snapshot = options?.snapshot ?? analyzeDocumentSnapshot(docText);
	const customExcluded =
		options?.excludedRanges !== undefined &&
		options.excludedRanges !== snapshot.excludedRanges &&
		isRangeInExcludedMarkdown(docText, from, to, options.excludedRanges);

	if (
		Boolean(options?.extraExcluded) ||
		customExcluded ||
		isRangeInUnsafeMarkdown(docText, from, to, snapshot)
	) {
		return {
			ok: false,
			reason: "excluded-context",
			message: "Cannot reconnect inside code blocks, inline code, math, ambiguous, or unverified contexts."
		};
	}

	for (const st of stationaryTokens) {
		if (rangesOverlapTokenSnapshot(from, to, st)) {
			return {
				ok: false,
				reason: "overlaps-existing-token",
				message: "Destination selection overlaps a stationary endpoint of this arrow."
			};
		}
	}

	const relocatedKeySet = new Set(relocatedTokens.map((t) => `${t.from}:${t.to}:${t.raw}`));
	const allTokens = options?.tokens ?? snapshot.tokens;
	for (const token of allTokens) {
		const key = `${token.from}:${token.to}:${token.raw}`;
		if (relocatedKeySet.has(key)) continue;
		if (from < token.to && to > token.from) {
			return {
				ok: false,
				reason: "overlaps-existing-token",
				message: `Destination overlaps existing arrow tag "${token.data.identifier}".`
			};
		}
	}

	if (isBox && (strippedProse.includes("{") || strippedProse.includes("}"))) {
		return {
			ok: false,
			reason: "contains-reserved-braces",
			message: "Box selection cannot contain literal '{' or '}' characters."
		};
	}

	return { ok: true, from, to };
}

function coalesceRelocationChanges(
	docText: string,
	deletes: Array<{ from: number; to: number }>,
	inserts: Array<{ pos: number; side: "after-del" | "before-del"; text: string; isRelocatedOpen?: boolean }>
): { changes: TextChangeSpec[]; relocatedExpectedOffset: number } {
	// Merge touching/overlapping deletion spans first
	const sortedDels = [...deletes].sort((a, b) => a.from - b.from || a.to - b.to);
	const mergedDels: Array<{ from: number; to: number }> = [];
	for (const del of sortedDels) {
		const prev = mergedDels[mergedDels.length - 1];
		if (prev && del.from <= prev.to) {
			prev.to = Math.max(prev.to, del.to);
		} else {
			mergedDels.push({ ...del });
		}
	}

	const attachedBefore = new Map<number, typeof inserts>();
	const attachedAfter = new Map<number, typeof inserts>();
	const standaloneByPos = new Map<number, typeof inserts>();

	for (const ins of inserts) {
		let handled = false;
		for (let di = 0; di < mergedDels.length; di++) {
			const del = mergedDels[di];
			if (ins.pos === del.from && ins.side === "before-del") {
				const arr = attachedBefore.get(di) ?? [];
				arr.push(ins);
				attachedBefore.set(di, arr);
				handled = true;
				break;
			}
			if (ins.pos === del.to && ins.side === "after-del") {
				const arr = attachedAfter.get(di) ?? [];
				arr.push(ins);
				attachedAfter.set(di, arr);
				handled = true;
				break;
			}
			if (ins.pos > del.from && ins.pos < del.to) {
				throw new Error(`Insertion at ${ins.pos} falls inside deleted token [${del.from}, ${del.to}]`);
			}
		}
		if (!handled) {
			const arr = standaloneByPos.get(ins.pos) ?? [];
			arr.push(ins);
			standaloneByPos.set(ins.pos, arr);
		}
	}

	interface CombinedOp {
		from: number;
		to: number;
		insert: string;
		relocatedOpenOffsetInInsert: number | null;
	}

	const ops: CombinedOp[] = [];

	for (let di = 0; di < mergedDels.length; di++) {
		const del = mergedDels[di];
		const before = attachedBefore.get(di) ?? [];
		const after = attachedAfter.get(di) ?? [];
		let insert = "";
		let openInInsert: number | null = null;

		for (const item of before) {
			if (item.isRelocatedOpen) {
				openInInsert = insert.length + (item.text.startsWith(" ") ? 1 : 0);
			}
			insert += item.text;
		}
		for (const item of after) {
			if (item.isRelocatedOpen) {
				openInInsert = insert.length + (item.text.startsWith(" ") ? 1 : 0);
			}
			insert += item.text;
		}

		ops.push({
			from: del.from,
			to: del.to,
			insert,
			relocatedOpenOffsetInInsert: openInInsert
		});
	}

	for (const [pos, items] of standaloneByPos.entries()) {
		// If both after-del (open) and before-del (close) somehow land on the same standalone pos,
		// before-del is end of previous span, after-del is start of next span.
		const ordered = [...items].sort((a, b) =>
			a.side === b.side ? 0 : a.side === "before-del" ? -1 : 1
		);
		let insert = "";
		let openInInsert: number | null = null;
		for (const item of ordered) {
			if (item.isRelocatedOpen) {
				// If non-box `" {a1}"`, point open tag starts after leading space
				openInInsert = insert.length + (item.text.startsWith(" ") ? 1 : 0);
			}
			insert += item.text;
		}
		ops.push({
			from: pos,
			to: pos,
			insert,
			relocatedOpenOffsetInInsert: openInInsert
		});
	}

	ops.sort((a, b) => a.from - b.from || a.to - b.to);

	let cumulativeDelta = 0;
	let relocatedExpectedOffset = -1;
	const finalChanges: TextChangeSpec[] = [];

	for (const op of ops) {
		if (op.relocatedOpenOffsetInInsert !== null) {
			relocatedExpectedOffset =
				op.from + cumulativeDelta + op.relocatedOpenOffsetInInsert;
		}
		cumulativeDelta += op.insert.length - (op.to - op.from);
		if (docText.slice(op.from, op.to) !== op.insert) {
			finalChanges.push({
				from: op.from,
				to: op.to,
				insert: op.insert
			});
		}
	}

	return { changes: finalChanges, relocatedExpectedOffset };
}

export function buildReconnectArrowChanges(
	docText: string,
	params: BuildReconnectArrowParams
): BuildReconnectArrowResult {
	const { arrowId, role, relocatedOpen, relocatedClose, newFrom, newTo } = params;

	const checkSnap = (snap: TokenAnchorSnapshot | null): boolean => {
		if (!snap) return true;
		return (
			snap.from >= 0 &&
			snap.to <= docText.length &&
			snap.from < snap.to &&
			docText.slice(snap.from, snap.to) === snap.raw
		);
	};

	if (!checkSnap(relocatedOpen) || !checkSnap(relocatedClose)) {
		return {
			ok: false,
			reason: "invalid-anchor-snapshot",
			message: "Moved anchor no longer matches the document."
		};
	}

	const snapshot = params.precomputedSnapshot ?? analyzeDocumentSnapshot(docText);
	const tokens = snapshot.tokens;
	const blockInfo = snapshot.blockInfo;
	if (snapshot.uncertainArrowIds.has(arrowId)) {
		return {
			ok: false,
			reason: "invalid-anchor-snapshot",
			message: `Connection "${arrowId}" is affected by an ambiguous or unverified region; resolve it before reconnecting.`
		};
	}
	const report = snapshot.diagnosticsReport;
	const group = report.groups.find((g) => g.arrowId === arrowId);
	if (!group || !group.start) {
		return {
			ok: false,
			reason: "invalid-anchor-snapshot",
			message: `Connection "${arrowId}" could not be resolved in the document.`
		};
	}
	if (group.duplicateStarts.length > 0) {
		return {
			ok: false,
			reason: "duplicate-id",
			message: `Resolve duplicate start tags for "${arrowId}" before reconnecting.`
		};
	}

	let expectedToken: DocumentArrowToken | null = null;
	let expectedClose: DocumentArrowToken | null = null;
	const stationaryTokens: TokenAnchorSnapshot[] = [];

	if (role === "source") {
		expectedToken = group.start;
		expectedClose = group.startClose;
		for (const branch of group.ends) {
			stationaryTokens.push(toTokenAnchorSnapshot(branch.open));
			if (branch.close) stationaryTokens.push(toTokenAnchorSnapshot(branch.close));
		}
	} else {
		const matchedBranch = group.ends.find(
			(e) =>
				e.open.from === relocatedOpen.from &&
				e.open.to === relocatedOpen.to &&
				e.open.raw === relocatedOpen.raw
		);
		if (!matchedBranch) {
			return {
				ok: false,
				reason: "invalid-anchor-snapshot",
				message: "Selected destination branch no longer matches the document."
			};
		}
		expectedToken = matchedBranch.open;
		expectedClose = matchedBranch.close;
		stationaryTokens.push(toTokenAnchorSnapshot(group.start));
		if (group.startClose) stationaryTokens.push(toTokenAnchorSnapshot(group.startClose));
		for (const branch of group.ends) {
			if (branch === matchedBranch) continue;
			stationaryTokens.push(toTokenAnchorSnapshot(branch.open));
			if (branch.close) stationaryTokens.push(toTokenAnchorSnapshot(branch.close));
		}
	}

	if (
		!expectedToken ||
		expectedToken.from !== relocatedOpen.from ||
		expectedToken.to !== relocatedOpen.to ||
		expectedToken.raw !== relocatedOpen.raw
	) {
		return {
			ok: false,
			reason: "invalid-anchor-snapshot",
			message: "Endpoint snapshot ownership check failed."
		};
	}

	const isBox = Boolean(expectedToken.data.isBox);
	if (isBox) {
		if (!expectedClose || !relocatedClose || expectedClose.from !== relocatedClose.from) {
			return {
				ok: false,
				reason: "invalid-anchor-snapshot",
				message: "Box endpoint has an unmatched closing tag; repair it first."
			};
		}
	}

	const relocatedTokens: TokenAnchorSnapshot[] = [relocatedOpen];
	if (isBox && relocatedClose) {
		relocatedTokens.push(relocatedClose);
	}

	const validation = validateReconnectRange(
		docText,
		newFrom,
		newTo,
		relocatedTokens,
		stationaryTokens,
		isBox,
		{
			excludedRanges: params.excludedRanges ?? blockInfo.excludedRanges,
			extraExcluded: params.extraExcluded,
			tokens,
			snapshot
		}
	);
	if (!validation.ok || validation.from === undefined || validation.to === undefined) {
		return {
			ok: false,
			reason: validation.reason,
			message: validation.message
		};
	}

	const destFrom = validation.from;
	const destTo = validation.to;

	if (
		isBox &&
		relocatedClose &&
		destFrom === relocatedOpen.to &&
		destTo === relocatedClose.from
	) {
		return {
			ok: false,
			reason: "unchanged-destination",
			message: "Destination matches the current anchor."
		};
	}

	const deletes: Array<{ from: number; to: number }> = [];
	const inserts: Array<{
		pos: number;
		side: "after-del" | "before-del";
		text: string;
		isRelocatedOpen?: boolean;
	}> = [];

	if (isBox && relocatedClose) {
		deletes.push(
			{ from: relocatedOpen.from, to: relocatedOpen.to },
			{ from: relocatedClose.from, to: relocatedClose.to }
		);
		inserts.push(
			{
				pos: destFrom,
				side: "after-del",
				text: relocatedOpen.raw,
				isRelocatedOpen: true
			},
			{
				pos: destTo,
				side: "before-del",
				text: relocatedClose.raw,
				isRelocatedOpen: false
			}
		);
	} else {
		const removal = getNonBoxRemovalRange(docText, relocatedOpen.from, relocatedOpen.to);
		deletes.push(removal);
		const needsLeadingSpace =
			destTo > 0 && !isWhitespace(docText[destTo - 1]) ? " " : "";
		inserts.push({
			pos: destTo,
			side: "before-del",
			text: `${needsLeadingSpace}${relocatedOpen.raw}`,
			isRelocatedOpen: true
		});
	}

	let coalesced: { changes: TextChangeSpec[]; relocatedExpectedOffset: number };
	try {
		coalesced = coalesceRelocationChanges(docText, deletes, inserts);
	} catch {
		return {
			ok: false,
			reason: "post-validation-failed",
			message: "Failed to construct non-overlapping text edits."
		};
	}

	if (coalesced.changes.length === 0) {
		return {
			ok: false,
			reason: "unchanged-destination",
			message: "Destination matches the current anchor."
		};
	}

	// Pre-dispatch simulated structural post-validation (Guardrail #1 & Refinement B)
	let previewDocText = "";
	try {
		previewDocText = applyTextChanges(docText, coalesced.changes);
	} catch {
		return {
			ok: false,
			reason: "post-validation-failed",
			message: "Reconnect aborted because simulated text changes conflicted."
		};
	}

	const beforeReport = report;
	const afterScan = analyzeDocumentArrowTokens(previewDocText);
	if (afterScan.snapshot.uncertainArrowIds.has(arrowId)) {
		return {
			ok: false,
			reason: "post-validation-failed",
			message: "Simulated reconnect made this connection uncertain; aborted safely."
		};
	}
	const afterReport = afterScan.snapshot.diagnosticsReport;

	// 1. Verify relocated endpoint exists at expected offset with identical raw & role
	const afterGroup = afterReport.groups.find((g) => g.arrowId === arrowId);
	if (!afterGroup || !afterGroup.start || afterGroup.ends.length !== group.ends.length) {
		return {
			ok: false,
			reason: "post-validation-failed",
			message: "Simulated reconnect altered group structure; aborted safely."
		};
	}

	const exactRelocatedOffset =
		coalesced.relocatedExpectedOffset >= 0 &&
		previewDocText.slice(
			coalesced.relocatedExpectedOffset,
			coalesced.relocatedExpectedOffset + relocatedOpen.raw.length
		) === relocatedOpen.raw
			? coalesced.relocatedExpectedOffset
			: afterScan.tokens.find(
					(t) => t.data.identifier === arrowId && t.raw === relocatedOpen.raw &&
						(role === "source" ? t === afterGroup.start : t !== afterGroup.start)
				)?.from ?? -1;

	if (role === "source") {
		if (
			afterGroup.start.from !== exactRelocatedOffset ||
			afterGroup.start.raw !== relocatedOpen.raw ||
			(isBox && (!afterGroup.startClose || afterGroup.startClose.raw !== relocatedClose?.raw))
		) {
			return {
				ok: false,
				reason: "post-validation-failed",
				message: "Simulated source verification failed; aborted safely."
			};
		}
		// Verify every end's raw individually
		const beforeEnds = group.ends.map((e) => `${e.open.raw}|${e.close?.raw ?? ""}`).sort();
		const afterEnds = afterGroup.ends.map((e) => `${e.open.raw}|${e.close?.raw ?? ""}`).sort();
		if (beforeEnds.join("\0") !== afterEnds.join("\0")) {
			return {
				ok: false,
				reason: "post-validation-failed",
				message: "Unaffected target endpoints changed unexpectedly; aborted safely."
			};
		}
	} else {
		if (afterGroup.start.raw !== group.start.raw || afterGroup.startClose?.raw !== group.startClose?.raw) {
			return {
				ok: false,
				reason: "post-validation-failed",
				message: "Source endpoint changed unexpectedly; aborted safely."
			};
		}
		const movedAfterBranch = afterGroup.ends.find(
			(e) => e.open.from === exactRelocatedOffset && e.open.raw === relocatedOpen.raw
		);
		if (
			!movedAfterBranch ||
			(isBox && (!movedAfterBranch.close || movedAfterBranch.close.raw !== relocatedClose?.raw))
		) {
			return {
				ok: false,
				reason: "post-validation-failed",
				message: "Relocated target verification failed; aborted safely."
			};
		}
		const beforeEndRaws = group.ends.map((e) => `${e.open.raw}|${e.close?.raw ?? ""}`).sort();
		const afterEndRaws = afterGroup.ends.map((e) => `${e.open.raw}|${e.close?.raw ?? ""}`).sort();
		if (beforeEndRaws.join("\0") !== afterEndRaws.join("\0")) {
			return {
				ok: false,
				reason: "post-validation-failed",
				message: "Sibling target endpoints changed unexpectedly; aborted safely."
			};
		}
	}

	// 2. Verify all unrelated arrows kept identical raw tokens and counts
	const beforeOtherIds = beforeReport.groups
		.filter((g) => g.arrowId !== arrowId)
		.map((g) => `${g.arrowId}:${g.start?.raw ?? ""}:${g.ends.map((e) => `${e.open.raw}|${e.close?.raw ?? ""}`).join(",")}`)
		.sort();
	const afterOtherIds = afterReport.groups
		.filter((g) => g.arrowId !== arrowId)
		.map((g) => `${g.arrowId}:${g.start?.raw ?? ""}:${g.ends.map((e) => `${e.open.raw}|${e.close?.raw ?? ""}`).join(",")}`)
		.sort();
	if (beforeOtherIds.join("\0") !== afterOtherIds.join("\0")) {
		return {
			ok: false,
			reason: "post-validation-failed",
			message: "Unrelated connections changed unexpectedly; aborted safely."
		};
	}

	// 3. Verify zero new structural diagnostics were introduced
	if (afterReport.diagnostics.length > beforeReport.diagnostics.length) {
		return {
			ok: false,
			reason: "post-validation-failed",
			message: "Reconnect would introduce a structural diagnostic; aborted safely."
		};
	}

	// 4. Verify reconnect did not alter Markdown excluded code/math contexts
	const beforeExcluded = blockInfo.excludedRanges.map((r) => docText.slice(r.from, r.to));
	const afterExcluded = afterScan.blockInfo.excludedRanges.map((r) => previewDocText.slice(r.from, r.to));
	if (
		beforeExcluded.length !== afterExcluded.length ||
		beforeExcluded.some((chunk, idx) => chunk !== afterExcluded[idx])
	) {
		return {
			ok: false,
			reason: "post-validation-failed",
			message: "Reconnect would alter Markdown code/math context; aborted safely."
		};
	}

	return {
		ok: true,
		changes: coalesced.changes,
		relocatedExpectedOffset: exactRelocatedOffset
	};
}

export function buildDeleteBranchChanges(
	docText: string,
	ref: SnapshotBranchRef,
	precomputedSnapshot?: DocumentAnalysisSnapshot
): BuildDeleteBranchResult {
	const snapshot = precomputedSnapshot ?? analyzeDocumentSnapshot(docText);
	if (!snapshot.inventoryComplete || snapshot.uncertainArrowIds.has(ref.arrowId)) {
		return {
			ok: false,
			reason: "invalid-branch-ref",
			message: `Connection "${ref.arrowId}" cannot be deleted safely inside an unverified or ambiguous region.`
		};
	}
	const check = validateBranchRefAgainstDoc(docText, ref, {
		tokens: snapshot.tokens,
		blockInfo: snapshot.blockInfo,
		snapshot
	});
	if (!check.valid || !check.group) {
		return {
			ok: false,
			reason: check.reason ?? "invalid-branch-ref",
			message: "Selected connection branch changed; refresh before deleting."
		};
	}

	if (check.group.ends.length <= 1) {
		const changes = buildDeleteArrowChanges(docText, ref.arrowId, { precomputedSnapshot: snapshot });
		return {
			ok: changes.length > 0,
			scope: "group",
			changes
		};
	}

	const deletions: Array<{ from: number; to: number }> = [];
	const endData = arrowSourceToArrowIdentifierData(ref.endOpen.raw.slice(1, -1));
	if (endData.isBox) {
		deletions.push({ from: ref.endOpen.from, to: ref.endOpen.to });
		if (ref.endClose) {
			deletions.push({ from: ref.endClose.from, to: ref.endClose.to });
		}
	} else {
		deletions.push(getNonBoxRemovalRange(docText, ref.endOpen.from, ref.endOpen.to));
	}

	deletions.sort((a, b) => a.from - b.from || a.to - b.to);
	const merged: TextChangeSpec[] = [];
	for (const del of deletions) {
		const prev = merged[merged.length - 1];
		if (prev && del.from <= prev.to) {
			prev.to = Math.max(prev.to, del.to);
		} else {
			merged.push({ from: del.from, to: del.to, insert: "" });
		}
	}
	if (merged.length === 0) {
		return {
			ok: false,
			reason: "invalid-branch-ref",
			message: "No changes required to remove this branch."
		};
	}

	try {
		const previewDoc = applyTextChanges(docText, merged);
		const postSnap = analyzeDocumentSnapshot(previewDoc);
		if (!postSnap.inventoryComplete || postSnap.uncertainArrowIds.has(ref.arrowId)) {
			return {
				ok: false,
				reason: "post-validation-failed",
				message: "Branch deletion failed post-validation; aborted without changes."
			};
		}
		const postGroup = postSnap.diagnosticsReport.groups.find((g) => g.arrowId === ref.arrowId);
		if (!postGroup || !postGroup.start || postGroup.ends.length !== check.group.ends.length - 1) {
			return {
				ok: false,
				reason: "post-validation-failed",
				message: "Branch deletion altered remaining endpoints unexpectedly; aborted safely."
			};
		}
	} catch {
		return {
			ok: false,
			reason: "post-validation-failed",
			message: "Branch deletion post-validation failed; aborted without changes."
		};
	}

	return {
		ok: true,
		scope: "branch",
		changes: merged
	};
}

export function buildGuidedRepairChanges(
	docText: string,
	action: GuidedRepairAction,
	precomputedSnapshot?: DocumentAnalysisSnapshot
): BuildGuidedRepairResult {
	const snapshot = precomputedSnapshot ?? analyzeDocumentSnapshot(docText);
	const tokens = snapshot.tokens;
	const blockInfo = snapshot.blockInfo;
	if (!snapshot.inventoryComplete || snapshot.uncertainArrowIds.has(action.arrowId)) {
		return {
			ok: false,
			reason: "stale-diagnostic",
			message: `Connection "${action.arrowId}" is currently suppressed inside an ambiguous or unverified region.`
		};
	}
	const pairing = snapshot.boxPairing;
	const report = snapshot.diagnosticsReport;

	const findExactToken = (snap: TokenAnchorSnapshot): DocumentArrowToken | undefined =>
		tokens.find((t) => t.from === snap.from && t.to === snap.to && t.raw === snap.raw);

	switch (action.kind) {
		case "remove-stray-closing": {
			const tok = findExactToken(action.token);
			if (!tok || !pairing.strayClosings.includes(tok) || tok.data.identifier !== action.arrowId) {
				return {
					ok: false,
					reason: "stale-diagnostic",
					message: "Stray closing tag no longer matches the document."
				};
			}
			const line = getLineNumberAtOffset(docText, tok.from, blockInfo);
			return {
				ok: true,
				changes: [{ from: tok.from, to: tok.to, insert: "" }],
				scopePreview: `Remove stray tag ${tok.raw} on Line ${line} (prose kept).`,
				requiresConfirmation: false
			};
		}

		case "remove-orphan-end": {
			const tok = findExactToken(action.token);
			const group = report.groups.find((g) => g.arrowId === action.arrowId);
			if (!tok || !group || group.start !== null || tok.data.identifier !== action.arrowId) {
				return {
					ok: false,
					reason: "stale-diagnostic",
					message: "Orphan destination tag no longer matches the document."
				};
			}
			const changes: TextChangeSpec[] = [];
			if (tok.data.isBox) {
				changes.push({ from: tok.from, to: tok.to, insert: "" });
				const close = pairing.pairs.get(tok);
				if (close) changes.push({ from: close.from, to: close.to, insert: "" });
			} else {
				const del = getNonBoxRemovalRange(docText, tok.from, tok.to);
				changes.push({ from: del.from, to: del.to, insert: "" });
			}
			changes.sort((a, b) => a.from - b.from);
			const line = getLineNumberAtOffset(docText, tok.from, blockInfo);
			return {
				ok: true,
				changes,
				scopePreview: `Remove 1 orphan destination tag ${tok.raw} on Line ${line} (prose kept).`,
				requiresConfirmation: false
			};
		}

		case "remove-all-orphans": {
			const group = report.groups.find((g) => g.arrowId === action.arrowId);
			if (!group || group.start !== null || group.ends.length === 0) {
				return {
					ok: false,
					reason: "stale-diagnostic",
					message: "Orphan destination tags no longer exist."
				};
			}
			const changes = buildDeleteArrowChanges(docText, action.arrowId, {
				precomputedSnapshot: snapshot
			});
			const lines = group.ends
				.map((e) => `L${getLineNumberAtOffset(docText, e.open.from, blockInfo)}`)
				.join(", ");
			return {
				ok: changes.length > 0,
				changes,
				scopePreview: `Remove all ${group.ends.length} orphan tag(s) for "${action.arrowId}" (${lines}); wrapped prose is preserved.`,
				requiresConfirmation: true
			};
		}

		case "delete-unpaired-start": {
			const tok = findExactToken(action.token);
			const group = report.groups.find((g) => g.arrowId === action.arrowId);
			if (!tok || !group || group.start !== tok || group.ends.length > 0) {
				return {
					ok: false,
					reason: "stale-diagnostic",
					message: "Unpaired source tag no longer matches the document."
				};
			}
			const changes: TextChangeSpec[] = [];
			if (tok.data.isBox) {
				changes.push({ from: tok.from, to: tok.to, insert: "" });
				if (group.startClose) {
					changes.push({ from: group.startClose.from, to: group.startClose.to, insert: "" });
				}
			} else {
				const del = getNonBoxRemovalRange(docText, tok.from, tok.to);
				changes.push({ from: del.from, to: del.to, insert: "" });
			}
			changes.sort((a, b) => a.from - b.from);
			const line = getLineNumberAtOffset(docText, tok.from, blockInfo);
			return {
				ok: true,
				changes,
				scopePreview: `Delete unpaired source tag ${tok.raw} on Line ${line} (wrapped prose preserved).`,
				requiresConfirmation: true
			};
		}

		case "convert-duplicate-start-to-end": {
			const tok = findExactToken(action.token);
			const group = report.groups.find((g) => g.arrowId === action.arrowId);
			if (!tok || !group || group.duplicateStarts.length < 2 || !group.duplicateStarts.includes(tok)) {
				return {
					ok: false,
					reason: "stale-diagnostic",
					message: "Duplicate source tag no longer matches the document."
				};
			}
			if (tok.data.isBox && (!pairing.pairs.has(tok) || pairing.ambiguousTokens.has(tok))) {
				return {
					ok: false,
					reason: "ambiguous-unclosed-box",
					message: "Selected box opening is unclosed or ambiguous; fix box tags before converting."
				};
			}
			const converted = serializeArrowEndTag({
				identifier: action.arrowId,
				isBox: Boolean(tok.data.isBox),
				arrowArrowhead:
					tok.data.arrowArrowhead && tok.data.arrowArrowhead !== NOARROW
						? tok.data.arrowArrowhead
						: undefined,
				boxColor: tok.data.boxColor
			});
			const line = getLineNumberAtOffset(docText, tok.from, blockInfo);
			return {
				ok: true,
				changes: [{ from: tok.from, to: tok.to, insert: converted }],
				scopePreview: `Convert start tag ${tok.raw} on Line ${line} into destination ${converted} (paired closing tag & text kept).`,
				requiresConfirmation: true
			};
		}

		case "split-duplicate-start-to-new-id": {
			const tok = findExactToken(action.token);
			const group = report.groups.find((g) => g.arrowId === action.arrowId);
			if (!tok || !group || group.duplicateStarts.length < 2 || !group.duplicateStarts.includes(tok)) {
				return {
					ok: false,
					reason: "stale-diagnostic",
					message: "Duplicate source tag no longer matches the document."
				};
			}
			const pairedClose = tok.data.isBox ? pairing.pairs.get(tok) ?? null : null;
			if (tok.data.isBox && (!pairedClose || pairing.ambiguousTokens.has(tok))) {
				return {
					ok: false,
					reason: "ambiguous-unclosed-box",
					message: "Cannot safely split because the box opening is unclosed or ambiguous in this block."
				};
			}
			const allocatedNewId = allocateNextArrowIdFromSnapshot(snapshot);
			if (!allocatedNewId) {
				return {
					ok: false,
					reason: "analysis-incomplete",
					message: "Cannot split into a new ID because document ID inventory is incomplete."
				};
			}
			// Rewrite ONLY the identifier prefix after `{` verbatim to preserve all options/attributes
			const newStartRaw = `{${allocatedNewId}${tok.raw.slice(1 + action.arrowId.length)}`;
			const changes: TextChangeSpec[] = [{ from: tok.from, to: tok.to, insert: newStartRaw }];
			if (pairedClose) {
				changes.push({
					from: pairedClose.from,
					to: pairedClose.to,
					insert: serializeArrowBoxClosingTag(allocatedNewId)
				});
			}
			changes.sort((a, b) => a.from - b.from);
			const line = getLineNumberAtOffset(docText, tok.from, blockInfo);
			return {
				ok: true,
				changes,
				allocatedNewId,
				scopePreview: `Split ONLY ${tok.raw} on Line ${line} into new ID "${allocatedNewId}" (existing destinations on "${action.arrowId}" remain untouched).`,
				requiresConfirmation: true
			};
		}

		case "remove-unclosed-box-open": {
			const tok = findExactToken(action.token);
			if (!tok || !pairing.unclosedOpens.includes(tok) || tok.data.identifier !== action.arrowId) {
				return {
					ok: false,
					reason: "stale-diagnostic",
					message: "Unclosed box tag no longer matches the document."
				};
			}
			if (pairing.ambiguousTokens.has(tok)) {
				return {
					ok: false,
					reason: "ambiguous-unclosed-box",
					message: "Aborted safely: ambiguous interleaved same-ID box tags in this block."
				};
			}
			const line = getLineNumberAtOffset(docText, tok.from, blockInfo);
			return {
				ok: true,
				changes: [{ from: tok.from, to: tok.to, insert: "" }],
				scopePreview: `Remove broken opening tag ${tok.raw} on Line ${line} (all prose preserved).`,
				requiresConfirmation: true
			};
		}

		case "attach-missing-target": {
			const group = report.groups.find((g) => g.arrowId === action.arrowId);
			if (!group || !group.start) {
				return {
					ok: false,
					reason: "stale-diagnostic",
					message: `Source "${action.arrowId}" could not be resolved.`
				};
			}
			const isBox = Boolean(group.start.data.isBox);
			const check = validateReconnectRange(
				docText,
				action.targetFrom,
				action.targetTo,
				[],
				[],
				isBox,
				{
					excludedRanges: blockInfo.excludedRanges,
					extraExcluded: action.extraExcluded,
					tokens,
					snapshot
				}
			);
			if (!check.ok || check.from === undefined || check.to === undefined) {
				return {
					ok: false,
					reason: check.reason,
					message: check.message
				};
			}
			const endTag = serializeArrowEndTag({ identifier: action.arrowId, isBox });
			const changes: TextChangeSpec[] = isBox
				? [
						{ from: check.from, to: check.from, insert: endTag },
						{
							from: check.to,
							to: check.to,
							insert: serializeArrowBoxClosingTag(action.arrowId)
						}
				  ]
				: [
						{
							from: check.to,
							to: check.to,
							insert: `${check.to > 0 && !isWhitespace(docText[check.to - 1]) ? " " : ""}${endTag}`
						}
				  ];
			return {
				ok: true,
				changes,
				scopePreview: `Attach missing destination ${endTag} to "${action.arrowId}" without altering source.`,
				requiresConfirmation: false
			};
		}

		case "attach-missing-source": {
			const group = report.groups.find((g) => g.arrowId === action.arrowId);
			if (!group || group.start !== null || group.ends.length === 0) {
				return {
					ok: false,
					reason: "stale-diagnostic",
					message: `Orphan group "${action.arrowId}" could not be resolved.`
				};
			}
			const isBox = Boolean(
				action.style.arrowType && action.style.arrowType.toLowerCase().includes(BOX)
			);
			const check = validateReconnectRange(
				docText,
				action.targetFrom,
				action.targetTo,
				[],
				[],
				isBox,
				{
					excludedRanges: blockInfo.excludedRanges,
					extraExcluded: action.extraExcluded,
					tokens,
					snapshot
				}
			);
			if (!check.ok || check.from === undefined || check.to === undefined) {
				return {
					ok: false,
					reason: check.reason,
					message: check.message
				};
			}
			const startTag = serializeArrowStartTag(
				{
					identifier: action.arrowId,
					color: action.style.color,
					boxColor: isBox ? action.style.boxColor : undefined,
					type: action.style.arrowType,
					isBox,
					lineStyle: action.style.lineStyle,
					arrowArrowhead: action.style.arrowhead === "double" ? ARROW : undefined,
					labelOrientation: action.style.labelOrientation
				},
				action.style.defaultLabelOrientation
			);
			const changes: TextChangeSpec[] = isBox
				? [
						{ from: check.from, to: check.from, insert: startTag },
						{
							from: check.to,
							to: check.to,
							insert: serializeArrowBoxClosingTag(action.arrowId)
						}
				  ]
				: [
						{
							from: check.to,
							to: check.to,
							insert: `${check.to > 0 && !isWhitespace(docText[check.to - 1]) ? " " : ""}${startTag}`
						}
				  ];
			const targetCount = group.ends.length;
			return {
				ok: true,
				changes,
				scopePreview:
					targetCount > 1
						? `Attach shared source ${startTag} for all ${targetCount} destinations of "${action.arrowId}".`
						: `Attach source ${startTag} for "${action.arrowId}".`,
				requiresConfirmation: targetCount > 1
			};
		}

		case "reselect-unclosed-box": {
			const tok = findExactToken(action.token);
			if (!tok || !pairing.unclosedOpens.includes(tok) || tok.data.identifier !== action.arrowId) {
				return {
					ok: false,
					reason: "stale-diagnostic",
					message: "Unclosed box tag no longer matches the document."
				};
			}
			if (pairing.ambiguousTokens.has(tok)) {
				return {
					ok: false,
					reason: "ambiguous-unclosed-box",
					message: "Aborted safely: ambiguous interleaved same-ID box tags in this block."
				};
			}
			const relocatedSnap = toTokenAnchorSnapshot(tok);
			const check = validateReconnectRange(
				docText,
				action.targetFrom,
				action.targetTo,
				[relocatedSnap],
				[],
				true,
				{
					excludedRanges: blockInfo.excludedRanges,
					extraExcluded: action.extraExcluded,
					tokens,
					snapshot
				}
			);
			if (!check.ok || check.from === undefined || check.to === undefined) {
				return {
					ok: false,
					reason: check.reason,
					message: check.message
				};
			}
			try {
				const coalesced = coalesceRelocationChanges(
					docText,
					[{ from: tok.from, to: tok.to }],
					[
						{
							pos: check.from,
							side: "after-del",
							text: tok.raw,
							isRelocatedOpen: true
						},
						{
							pos: check.to,
							side: "before-del",
							text: serializeArrowBoxClosingTag(action.arrowId)
						}
					]
				);
				if (coalesced.changes.length === 0) {
					return {
						ok: false,
						reason: "unchanged-destination",
						message: "No changes required for this box."
					};
				}
				const previewText = applyTextChanges(docText, coalesced.changes);
				const afterScan = analyzeDocumentArrowTokens(previewText);
				const afterPairing = afterScan.snapshot.boxPairing;
				const expectedOpen = afterScan.tokens.find(
					(t) =>
						t.from === coalesced.relocatedExpectedOffset &&
						t.raw === tok.raw
				);
				if (!expectedOpen || !afterPairing.pairs.has(expectedOpen)) {
					return {
						ok: false,
						reason: "post-validation-failed",
						message: "Re-wrapped box failed post-validation; aborted safely."
					};
				}
				const beforeOtherUnclosed = pairing.unclosedOpens.filter(
					(u) => u.data.identifier !== action.arrowId
				).length;
				const afterOtherUnclosed = afterPairing.unclosedOpens.filter(
					(u) => u.data.identifier !== action.arrowId
				).length;
				if (afterOtherUnclosed > beforeOtherUnclosed) {
					return {
						ok: false,
						reason: "post-validation-failed",
						message: "Re-wrapping introduced an error on another box; aborted safely."
					};
				}
				return {
					ok: true,
					changes: coalesced.changes,
					scopePreview: `Re-wrap selected text with ${tok.raw}...{/${action.arrowId}}.`,
					requiresConfirmation: false
				};
			} catch {
				return {
					ok: false,
					reason: "post-validation-failed",
					message: "Failed to coalesce box repair changes safely."
				};
			}
		}
	}
}

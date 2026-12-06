import { ARROW, BOX, MARGIN } from "./consts";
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

function maskRangePreservingNewlines(text: string, start: number, end: number): string {
	let out = "";
	for (let i = start; i < end; i++) {
		const ch = text[i];
		out += ch === "\n" || ch === "\r" ? ch : " ";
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
	return pos >= limit || (pos === limit - 1 && text[pos] === "\r");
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
				const markerDigits = docText.slice(p, d);
				const markerIndent = peekIndentColumns(docText, { pos: d + 1, virtualSpaces: 0 }, lineEnd);
				// Per CommonMark §5.2, only a non-empty ordered list starting with `1`
				// can interrupt an active paragraph.
				if (
					interruptingParagraph &&
					(markerDigits !== "1" || isRestBlank(docText, markerIndent.pos, lineEnd))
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

/**
 * Masks Markdown excluded regions (fenced code blocks including arbitrarily nested
 * blockquote/callout/list containers, CommonMark indented code blocks, inline code,
 * block math `$$...$$`, and inline math `$...$`) with spaces while preserving exact
 * string length and line breaks so character offsets match `docText` 1:1.
 */
function analyzeExcludedMarkdown(docText: string): {
	masked: string;
	excludedRanges: ExcludedMarkdownRange[];
} {
	const n = docText.length;
	const chunks: string[] = [];
	const excludedRanges: ExcludedMarkdownRange[] = [];
	const containers: BlockContainer[] = [];
	let inParagraph = false;
	let i = 0;

	const pushExcludedRange = (start: number, end: number) => {
		if (end > start) {
			excludedRanges.push({ from: start, to: end });
		}
		chunks.push(maskRangePreservingNewlines(docText, start, end));
	};

	while (i < n) {
		const atLineStart = i === 0 || docText[i - 1] === "\n";

		// 1. Line-start Markdown block constructs: fenced code blocks & CommonMark §4.4 indented code blocks
		if (atLineStart) {
			let lineEnd = docText.indexOf("\n", i);
			if (lineEnd === -1) lineEnd = n;
			const nextLineStart = lineEnd < n ? lineEnd + 1 : n;

			const { pos: j, relIndent, isBlank, containerChanged } = parseLineContainers(
				docText,
				i,
				lineEnd,
				containers,
				inParagraph
			);

			if (containerChanged) {
				inParagraph = false;
			}

			if (isBlank) {
				inParagraph = false;
				chunks.push(docText.slice(i, nextLineStart));
				i = nextLineStart;
				continue;
			}

			// 1a. CommonMark §4.4 indented code block (4+ spaces relative to active container,
			// cannot interrupt an active paragraph).
			if (!inParagraph && relIndent >= 4) {
				pushExcludedRange(i, nextLineStart);
				i = nextLineStart;
				continue;
			}

			// 1b. Fenced code blocks (``` or ~~~), top-level or nested inside arbitrary container stacks
			const fenceChar = relIndent <= 3 && j < lineEnd ? docText[j] : "";
			if (fenceChar === "`" || fenceChar === "~") {
				let fenceEnd = j;
				while (fenceEnd < lineEnd && docText[fenceEnd] === fenceChar) {
					fenceEnd++;
				}
				const fenceLen = fenceEnd - j;
				if (fenceLen >= 3) {
					const infoString = docText.slice(fenceEnd, lineEnd);
					// CommonMark: backtick fence info strings cannot contain backticks
					// (prevents treating single-line ```inline``` code as a fenced block)
					const isValidFence = fenceChar === "~" || !infoString.includes("`");

					if (isValidFence) {
						const fenceContainers: readonly BlockContainer[] = [...containers];
						let pos = nextLineStart;
						let blockEnd = pos;

						while (pos < n) {
							let nextLineEnd = docText.indexOf("\n", pos);
							if (nextLineEnd === -1) nextLineEnd = n;

							const lineMatch = matchExistingContainers(
								docText,
								pos,
								nextLineEnd,
								fenceContainers
							);

							// Leaving any enclosing blockquote or list container terminates the fence
							// before this line so a dedented fence starts a new block on the next pass.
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
							// Per CommonMark §4.5, a closing fence has at most 3 spaces of indentation
							// relative to its enclosing container.
							const isClosingFence =
								afterContainers.cols <= 3 &&
								closeLen >= fenceLen &&
								tail === nextLineEnd;

							blockEnd = nextLineEnd < n ? nextLineEnd + 1 : n;
							pos = blockEnd;

							if (isClosingFence) {
								break;
							}
						}

						inParagraph = false;
						pushExcludedRange(i, blockEnd);
						i = blockEnd;
						continue;
					}
				}
			}

			const endsParagraph: boolean =
				relIndent <= 3 &&
				(isAtxHeadingLine(docText, j, lineEnd) ||
					isThematicBreakLine(docText, j, lineEnd) ||
					(inParagraph && isSetextHeadingUnderline(docText, j, lineEnd)));
			inParagraph = !endsParagraph;
		}

		const ch = docText[i];

		// 2. Escaped backslashes, dollars, and backticks
		if (ch === "\\" && i + 1 < n) {
			const next = docText[i + 1];
			if (next === "\\" || next === "$" || next === "`") {
				chunks.push(ch, next);
				i += 2;
				continue;
			}
		}

		// 3. Inline code (`...`, ``...``, etc.)
		if (ch === "`") {
			let tickEnd = i;
			while (tickEnd < n && docText[tickEnd] === "`") {
				tickEnd++;
			}
			const tickCount = tickEnd - i;

			let k = tickEnd;
			let closeEnd = -1;
			while (k < n) {
				if (docText[k] === "\n") {
					const nextCharIdx = docText[k + 1] === "\r" ? k + 2 : k + 1;
					if (nextCharIdx < n && docText[nextCharIdx] === "\n") {
						break;
					}
					k++;
					continue;
				}
				if (docText[k] === "`") {
					let runEnd = k;
					while (runEnd < n && docText[runEnd] === "`") {
						runEnd++;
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

			if (closeEnd !== -1) {
				pushExcludedRange(i, closeEnd);
				i = closeEnd;
			} else {
				chunks.push(docText.slice(i, tickEnd));
				i = tickEnd;
			}
			continue;
		}

		// 4. Block math ($$...$$)
		if (ch === "$" && i + 1 < n && docText[i + 1] === "$") {
			let k = i + 2;
			let closeEnd = -1;
			while (k < n) {
				if (docText[k] === "\\" && k + 1 < n) {
					k += 2;
					continue;
				}
				if (docText[k] === "$" && k + 1 < n && docText[k + 1] === "$") {
					closeEnd = k + 2;
					break;
				}
				k++;
			}

			if (closeEnd !== -1) {
				pushExcludedRange(i, closeEnd);
				let tail = closeEnd;
				while (tail < n && (isSpaceOrTab(docText[tail]) || docText[tail] === "\r")) {
					tail += 1;
				}
				if (tail === n || docText[tail] === "\n") {
					inParagraph = false;
				}
				i = closeEnd;
			} else {
				chunks.push("$$");
				i += 2;
			}
			continue;
		}

		// 5. Inline math ($...$)
		if (ch === "$" && i + 1 < n && !isWhitespace(docText[i + 1])) {
			let k = i + 1;
			let closeEnd = -1;
			while (k < n && docText[k] !== "\n" && docText[k] !== "\r") {
				if (docText[k] === "\\" && k + 1 < n) {
					k += 2;
					continue;
				}
				if (docText[k] === "$") {
					if (k + 1 < n && docText[k + 1] === "$") {
						break;
					}
					if (!isWhitespace(docText[k - 1])) {
						closeEnd = k + 1;
						break;
					}
				}
				k++;
			}

			if (closeEnd !== -1) {
				pushExcludedRange(i, closeEnd);
				i = closeEnd;
			} else {
				chunks.push("$");
				i += 1;
			}
			continue;
		}

		chunks.push(ch);
		i++;
	}

	return {
		masked: chunks.join(""),
		excludedRanges
	};
}

function maskExcludedMarkdown(docText: string): string {
	return analyzeExcludedMarkdown(docText).masked;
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
	rawSourceText: string = plainText
): DocumentArrowToken[] {
	const tokens: DocumentArrowToken[] = [];

	ARROW_TOKEN_REGEX.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = ARROW_TOKEN_REGEX.exec(plainText)) !== null) {
		const from = match.index;
		const to = from + match[0].length;
		const raw = rawSourceText.slice(from, to);
		const data = arrowSourceToArrowIdentifierData(raw.slice(1, -1));
		if (!data.identifier || !data.identifier.trim()) continue;
		tokens.push({ from, to, raw, data });
	}

	return tokens;
}

export function scanDocumentArrowTokens(docText: string): DocumentArrowToken[] {
	const masked = maskExcludedMarkdown(docText);
	return scanPlainTextArrowTokens(masked, docText);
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

export function findArrowIdAtOffset(docText: string, offset: number): string | null {
	if (offset < 0 || offset > docText.length) {
		return null;
	}

	const tokens = scanDocumentArrowTokens(docText);

	// 1. Direct hit on any arrow token `{...}`
	for (const token of tokens) {
		if (offset >= token.from && offset <= token.to) {
			return token.data.identifier;
		}
	}

	// 2. Hit inside wrapped text between a box opening tag and its matching closing tag `{/id}`
	const openBoxesById = new Map<string, DocumentArrowToken[]>();
	let bestMatch: { id: string; spanLen: number } | null = null;

	for (const token of tokens) {
		const id = token.data.identifier;
		if (token.data.isBoxClosing) {
			const stack = openBoxesById.get(id);
			if (stack && stack.length > 0) {
				const openToken = stack.pop()!;
				if (offset >= openToken.from && offset <= token.to) {
					const spanLen = token.to - openToken.from;
					if (!bestMatch || spanLen < bestMatch.spanLen) {
						bestMatch = { id, spanLen };
					}
				}
			}
		} else if (token.data.isBox) {
			let stack = openBoxesById.get(id);
			if (!stack) {
				stack = [];
				openBoxesById.set(id, stack);
			}
			stack.push(token);
		}
	}

	return bestMatch ? bestMatch.id : null;
}

export function getArrowEditInitialState(
	docText: string,
	targetId: string
): ArrowEditInitialState | null {
	if (!targetId) return null;

	const tokens = scanDocumentArrowTokens(docText);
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
	defaultOrientation?: LabelOrientation
): TextChangeSpec[] {
	if (!oldId) return [];

	const sanitizedNewId = newId.trim() || oldId;
	const tokens = scanDocumentArrowTokens(docText);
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
	return changes;
}

export function buildDeleteArrowChanges(
	docText: string,
	targetId: string
): TextChangeSpec[] {
	if (!targetId) return [];

	const tokens = scanDocumentArrowTokens(docText);
	const targetTokens = tokens.filter((t) => t.data.identifier === targetId);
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

	return merged.map(({ from, to }) => ({ from, to, insert: "" }));
}

function collectArrowIdSet(tokens: DocumentArrowToken[]): Set<string> {
	const ids = new Set<string>();
	for (const token of tokens) {
		if (token.data.identifier) {
			ids.add(token.data.identifier);
		}
	}
	return ids;
}

function allocateNextArrowIdFromTokens(tokens: DocumentArrowToken[]): string {
	const ids = collectArrowIdSet(tokens);
	let n = 1;
	while (ids.has(`a${n}`)) {
		n++;
	}
	return `a${n}`;
}

export function allocateNextArrowId(docText: string): string {
	return allocateNextArrowIdFromTokens(scanDocumentArrowTokens(docText));
}

export function validateConnectRange(
	docText: string,
	range: ConnectTextRange,
	options: {
		isBox: boolean;
		extraExcluded?: boolean;
		tokens?: DocumentArrowToken[];
		excludedRanges?: ExcludedMarkdownRange[];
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

	if (
		Boolean(options.extraExcluded) ||
		isRangeInExcludedMarkdown(docText, from, to, options.excludedRanges)
	) {
		return {
			ok: false,
			reason: "excluded-context",
			message: "Cannot create arrows inside code blocks, inline code, or math."
		};
	}

	const tokens = options.tokens ?? scanDocumentArrowTokens(docText);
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
	params: ConnectArrowParams
): BuildConnectArrowResult {
	const { source, target, style } = params;
	const isBox = Boolean(style.arrowType && style.arrowType.toLowerCase().includes(BOX));
	const { masked, excludedRanges } = analyzeExcludedMarkdown(docText);
	const tokens = scanPlainTextArrowTokens(masked, docText);

	const sourceValidation = validateConnectRange(docText, source, {
		isBox,
		extraExcluded: params.sourceExcluded,
		tokens,
		excludedRanges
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
		tokens,
		excludedRanges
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
	const existingIds = collectArrowIdSet(tokens);
	if (params.identifier !== undefined) {
		const trimmed = params.identifier.trim();
		if (!trimmed || trimmed.includes("{") || trimmed.includes("}") || trimmed.includes("|")) {
			return {
				ok: false,
				reason: "invalid-id",
				message: "Arrow ID cannot be empty or contain '{', '}', or '|'."
			};
		}
		if (existingIds.has(trimmed)) {
			return {
				ok: false,
				reason: "duplicate-id",
				message: `Arrow ID "${trimmed}" already exists in this note.`
			};
		}
		arrowId = trimmed;
	} else {
		arrowId = allocateNextArrowIdFromTokens(tokens);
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

		return {
			ok: true,
			arrowId,
			isBox: true,
			changes: merged
		};
	}

	const changes: TextChangeSpec[] = [
		{ from: source.to, to: source.to, insert: ` ${startTag}` },
		{ from: target.to, to: target.to, insert: ` ${endTag}` }
	].sort((a, b) => a.from - b.from);

	return {
		ok: true,
		arrowId,
		isBox: false,
		changes
	};
}

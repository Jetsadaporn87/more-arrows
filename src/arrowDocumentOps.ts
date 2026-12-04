import { ARROW, BOX, MARGIN } from "./consts";
import type { LabelOrientation } from "./settings";
import {
	ArrowIdentifierData,
	ArrowLineStyle,
	ArrowStartTagInput,
	arrowSourceToArrowIdentifierData,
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

const ARROW_TOKEN_REGEX = /{([^{}\r\n]+)}/g;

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

/**
 * Masks Markdown excluded regions (fenced code blocks, inline code, block math `$$...$$`,
 * and inline math `$...$`) with spaces while preserving exact string length and line breaks
 * so character offsets match `docText` 1:1.
 */
function maskExcludedMarkdown(docText: string): string {
	const n = docText.length;
	const chunks: string[] = [];
	let i = 0;

	while (i < n) {
		const atLineStart = i === 0 || docText[i - 1] === "\n";

		// 1. Fenced code blocks (``` or ~~~)
		if (atLineStart) {
			let j = i;
			while (j < n && isSpaceOrTab(docText[j])) {
				j++;
			}
			const fenceChar = docText[j];
			if (fenceChar === "`" || fenceChar === "~") {
				let fenceEnd = j;
				while (fenceEnd < n && docText[fenceEnd] === fenceChar) {
					fenceEnd++;
				}
				const fenceLen = fenceEnd - j;
				if (fenceLen >= 3) {
					let lineEnd = docText.indexOf("\n", fenceEnd);
					if (lineEnd === -1) lineEnd = n;

					const infoString = docText.slice(fenceEnd, lineEnd);
					// CommonMark: backtick fence info strings cannot contain backticks
					// (prevents treating single-line ```inline``` code as a fenced block)
					const isValidFence = fenceChar === "~" || !infoString.includes("`");

					if (isValidFence) {
						let pos = lineEnd < n ? lineEnd + 1 : n;
						let blockEnd = pos;

						while (pos < n) {
							let nextLineEnd = docText.indexOf("\n", pos);
							if (nextLineEnd === -1) nextLineEnd = n;

							let k = pos;
							while (k < nextLineEnd && isSpaceOrTab(docText[k])) {
								k++;
							}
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

							blockEnd = nextLineEnd < n ? nextLineEnd + 1 : n;
							pos = blockEnd;

							if (closeLen >= fenceLen && tail === nextLineEnd) {
								break;
							}
						}

						chunks.push(maskRangePreservingNewlines(docText, i, blockEnd));
						i = blockEnd;
						continue;
					}
				}
			}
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
				chunks.push(maskRangePreservingNewlines(docText, i, closeEnd));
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
				chunks.push(maskRangePreservingNewlines(docText, i, closeEnd));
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
				chunks.push(maskRangePreservingNewlines(docText, i, closeEnd));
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

	return chunks.join("");
}

export function scanDocumentArrowTokens(docText: string): DocumentArrowToken[] {
	const masked = maskExcludedMarkdown(docText);
	const tokens: DocumentArrowToken[] = [];

	ARROW_TOKEN_REGEX.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = ARROW_TOKEN_REGEX.exec(masked)) !== null) {
		const from = match.index;
		const to = from + match[0].length;
		const raw = docText.slice(from, to);
		const data = arrowSourceToArrowIdentifierData(raw.slice(1, -1));
		if (!data.identifier || !data.identifier.trim()) continue;
		tokens.push({ from, to, raw, data });
	}

	return tokens;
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
	const closeTag = `{/${sanitizedNewId}}`;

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

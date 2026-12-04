import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import { Workspace, MarkdownView } from "obsidian";
import { ARROW, MARGIN, NOARROW, BOX, arrowTypes, arrowPlugTypes } from "./consts";
import { ArrowsPluginSettings, LabelOrientation } from "./settings";

export type ArrowLineStyle = "solid" | "dashed" | "dotted";

export interface ArrowIdentifierData {
    identifier: string,
    arrowSource: string,
    isStart: boolean,
    opacity: number,
    color?: string,
    boxColor?: string,
    type?: string,
    track?: number,
    arrowArrowhead?: string,
    isBox?: boolean,
    isBoxClosing?: boolean,
    label?: string,
    labelOrientation?: LabelOrientation,
    lineStyle?: ArrowLineStyle
}

export interface ArrowStartTagInput {
    identifier: string;
    color?: string;
    boxColor?: string;
    type?: string;
    isBox?: boolean;
    track?: number;
    arrowArrowhead?: string;
    opacity?: number;
    lineStyle?: ArrowLineStyle;
    label?: string;
    labelOrientation?: LabelOrientation;
}

export interface ArrowEndTagInput {
    identifier: string;
    isBox?: boolean;
    arrowArrowhead?: string;
    boxColor?: string;
}

export interface ArrowIdentifierPosData {
    from: number,
    to: number,
    arrowData: ArrowIdentifierData
}

export interface ArrowIdentifierCollection {
    identifier: string,
    start?: ArrowIdentifierPosData,
    ends: ArrowIdentifierPosData[],
    boxClosings: ArrowIdentifierPosData[]
}

export type MarkerKind = "arrow" | "disc";

export function rangeWithinExcludedContext(from: number, to: number, state: EditorState) {
    const tree = syntaxTree(state);
    const tokenFrom = tree.resolveInner(from, 1).name;
    const tokenTo = tree.resolveInner(to, -1).name;

    return ["math", "codeblock", "inline-code"].some((val) => (tokenFrom.contains(val) || tokenTo.contains(val)));
}

export function arrowSourceToArrowIdentifierData(arrowSource: string):ArrowIdentifierData {
    const options = arrowSource.split("|");

    const result:ArrowIdentifierData = {
        identifier: "",
        arrowSource: arrowSource,
        isStart: options.length != 1,
        type: MARGIN,
        opacity: 1,
        isBox: false
    };

    // Allow removing the arrowhead from an end identifier
    // By inserting "no-arrow" to the end of the syntax, e.g. {test|no-arrow}
    if (result.isStart && options.length === 2 && arrowPlugTypes.contains(options[1].trim().toLowerCase())) {
        result.isStart = false;
    }
    
    // Treat {id|box}, {id|box|no-arrow}, {id|box|#color}, {id|box|no-arrow|#color} as end identifiers
    if (result.isStart && options.length >= 2 && options[1].trim().toLowerCase() === BOX) {
        const trailing = options.slice(2).map(o => o.trim()).filter(Boolean);
        const onlyEndBoxOptions = trailing.every(opt => {
            const lower = opt.toLowerCase();
            if (arrowPlugTypes.contains(lower)) return true;
            if (
                opt.includes("=") ||
                opt.includes(",") ||
                lower.includes(":") ||
                lower === "vertical" ||
                lower === "horizontal" ||
                arrowTypes.contains(lower)
            ) {
                return false;
            }
            const asNum = Number(opt);
            if (!isNaN(asNum)) return false;
            return true;
        });
        if (onlyEndBoxOptions) {
            result.isStart = false;
        }
    }

    result.arrowArrowhead = result.isStart ? NOARROW : ARROW;

    let identifier = options.shift();
    
    // Check if identifier starts with "/" to indicate a closing tag for box
    if (identifier && identifier.startsWith("/")) {
        identifier = identifier.substring(1);
        result.isStart = false;
        result.isBoxClosing = true;
    }
    
    result.identifier = identifier ? identifier : "";

    const assignColors = (colorExpr: string) => {
        if (colorExpr.contains(",")) {
            const colors = colorExpr.split(",").map(c => c.trim()).filter(Boolean);
            if (!result.color && colors.length > 0) {
                result.color = colors[0];
                if (colors.length > 1) {
                    result.boxColor = colors[1];
                }
            }
        } else if (colorExpr && !result.color) {
            result.color = colorExpr;
        }
    };

    const assignTypeOrBox = (typeExpr: string) => {
        const lower = typeExpr.toLowerCase();
        if (lower.contains(BOX)) {
            result.isBox = true;
            const parts = lower.split(",");
            for (const part of parts) {
                const trimmedPart = part.trim();
                if (arrowTypes.contains(trimmedPart)) {
                    result.type = trimmedPart;
                }
            }
        } else if (arrowTypes.contains(lower)) {
            result.type = lower;
        }
    };

    if (result.isStart) {
        for (const rawOption of options) {
            const option = rawOption.trim();
            if (!option) continue;

            const lowerOption = option.toLowerCase();
            if (lowerOption.startsWith("label=") || lowerOption.startsWith("label:")) {
                const labelText = option.slice(6).trim();
                if (labelText) {
                    result.label = labelText;
                }
                continue;
            }

            if (option.includes("=")) {
                const eqIdx = option.indexOf("=");
                const key = option.slice(0, eqIdx).trim().toLowerCase();
                const val = option.slice(eqIdx + 1).trim();
                const lowerVal = val.toLowerCase();

                if (key === "style") {
                    if (lowerVal === "solid" || lowerVal === "dashed" || lowerVal === "dotted") {
                        result.lineStyle = lowerVal;
                    }
                } else if (key === "orient") {
                    if (lowerVal === "vertical" || lowerVal === "horizontal") {
                        result.labelOrientation = lowerVal;
                    }
                } else if (key === "track") {
                    const n = Number(val);
                    if (val !== "" && !isNaN(n) && Number.isInteger(n) && n >= 0 && n <= 30) {
                        result.track = n;
                    }
                } else if (key === "opacity") {
                    const n = Number(val);
                    if (val !== "" && !isNaN(n) && n > 0 && n <= 1) {
                        result.opacity = n;
                    }
                } else if (key === "type") {
                    assignTypeOrBox(val);
                } else if (key === "color") {
                    assignColors(val);
                } else if (key === "head") {
                    if (arrowPlugTypes.contains(lowerVal)) {
                        result.arrowArrowhead = lowerVal;
                    }
                }
                // Unknown key=value tokens are safely ignored instead of being treated as CSS colors
                continue;
            }

            if (lowerOption === "vertical" || lowerOption === "horizontal") {
                result.labelOrientation = lowerOption;
                continue;
            }

            const optionAsNumber = Number(option);

            // Check if option contains "box" (e.g., "straight,box" or "box")
            if (lowerOption.contains(BOX) || arrowTypes.contains(lowerOption)) {
                assignTypeOrBox(lowerOption);
            }
            else if (arrowPlugTypes.contains(lowerOption)) {
                result.arrowArrowhead = lowerOption;
            }
            else if (option !== "" && !isNaN(optionAsNumber) && Number.isInteger(optionAsNumber) && optionAsNumber >= 0 && optionAsNumber <= 30) {
                result.track = optionAsNumber;
            }
            else if (option !== "" && !isNaN(optionAsNumber) && optionAsNumber > 0 && optionAsNumber < 1) {
                result.opacity = optionAsNumber;
            }
            else {
                // Handle colors (can be two colors separated by comma for box)
                // e.g., "#1e90ff, #ffffff" or just "#1e90ff"
                assignColors(option);
            }
        }
    }
    else if (!result.isBoxClosing) {
        // For end identifiers (not box closing), allow box option and color
        for (const rawOption of options) {
            const option = rawOption.trim();
            if (!option) continue;
            const lowerOption = option.toLowerCase();

            if (option.includes("=")) {
                const eqIdx = option.indexOf("=");
                const key = option.slice(0, eqIdx).trim().toLowerCase();
                const val = option.slice(eqIdx + 1).trim();
                const lowerVal = val.toLowerCase();

                if (key === "head" && arrowPlugTypes.contains(lowerVal)) {
                    result.arrowArrowhead = lowerVal;
                } else if (key === "type") {
                    assignTypeOrBox(val);
                } else if (key === "color" && result.isBox && !result.color) {
                    result.boxColor = val;
                }
                continue;
            }

            if (lowerOption.contains(BOX)) {
                assignTypeOrBox(lowerOption);
            }
            else if (arrowPlugTypes.contains(lowerOption)) {
                result.arrowArrowhead = lowerOption;
            }
            else {
                // Handle colors for box border
                if (option.contains(",")) {
                    assignColors(option);
                }
                else {
                    // Single color - use as box color for end identifiers with box
                    if (!result.color && result.isBox) {
                        result.boxColor = option;
                    }
                }
            }
        }
    }

    return result;
}

export function serializeArrowStartTag(
    data: ArrowStartTagInput,
    defaultLabelOrientation?: LabelOrientation
): string {
    const id = data.identifier.trim();
    const parts: string[] = [id];

    const isBox = Boolean(data.isBox || (data.type && data.type.toLowerCase().includes(BOX)));
    const color = data.color?.trim();
    const boxColor = data.boxColor?.trim();

    if (color) {
        if (isBox && boxColor) {
            parts.push(`${color}, ${boxColor}`);
        } else {
            parts.push(color);
        }
    }

    const rawBaseType = (data.type || MARGIN)
        .split(",")
        .map(p => p.trim().toLowerCase())
        .find(p => arrowTypes.contains(p)) || MARGIN;

    if (isBox) {
        parts.push(rawBaseType === MARGIN ? BOX : `${rawBaseType},${BOX}`);
    } else if (rawBaseType !== MARGIN) {
        parts.push(rawBaseType);
    }

    if (
        data.track !== undefined &&
        Number.isInteger(data.track) &&
        data.track >= 0 &&
        data.track <= 30
    ) {
        parts.push(data.track.toString());
    }

    if (data.arrowArrowhead === ARROW) {
        parts.push(ARROW);
    }

    if (data.opacity !== undefined && data.opacity > 0 && data.opacity < 1) {
        parts.push(data.opacity.toString());
    }

    if (data.lineStyle && data.lineStyle !== "solid") {
        parts.push(`style=${data.lineStyle}`);
    }

    const label = data.label?.trim();
    if (label) {
        parts.push(`label=${label}`);
        if (data.labelOrientation && data.labelOrientation !== defaultLabelOrientation) {
            parts.push(data.labelOrientation);
        }
    }

    return `{${parts.join("|")}}`;
}

export function serializeArrowEndTag(data: ArrowEndTagInput): string {
    const id = data.identifier.trim();
    const parts: string[] = [id];

    if (data.isBox) {
        parts.push(BOX);
    }

    if (data.arrowArrowhead === NOARROW) {
        parts.push(NOARROW);
    }

    const boxColor = data.boxColor?.trim();
    if (data.isBox && boxColor) {
        parts.push(boxColor);
    }

    return `{${parts.join("|")}}`;
}

export function serializeArrowBoxClosingTag(identifier: string): string {
    return `{/${identifier.trim()}}`;
}

export function arrowIdentifierCollectionIsResolved(arrowIdentifierCollection: ArrowIdentifierCollection):boolean {
    if (!arrowIdentifierCollection.start) return false;

    return arrowIdentifierCollection.ends.length > 0;
}

function getUserDefinedColorsDict(arrowSettings: ArrowsPluginSettings) {
    const dict: {[colorName: string]: string} = {};

    const lines = arrowSettings.userDefinedColors.split("\n");
    lines.forEach(val => {
        const line = val.replaceAll(" ", "").split(":");

        if (line[1])
            dict[line[0]] = line[1];
    });

    return dict;
}

export function colorToEffectiveColor(colorName: string | undefined, arrowSettings: ArrowsPluginSettings):string {
    let defaultColor = arrowSettings.defaultArrowColor;
    if (!defaultColor) defaultColor = "var(--text-normal)";

    if (!colorName) return defaultColor;

    // TODO: no need to process dict on every keypress
    const userDefinedColors = getUserDefinedColorsDict(arrowSettings);
    if (colorName in userDefinedColors) {
        return userDefinedColors[colorName];
    }

    return colorName;
}

export function getStartEndMarkers(arrowStartPlug?: string, arrowEndPlug?: string): { startMarker: MarkerKind; endMarker: MarkerKind } {
    return {
        startMarker: arrowStartPlug === ARROW ? "arrow" : "disc",
        endMarker: arrowEndPlug === ARROW ? "arrow" : "disc"
    };
}

export function getEffectiveLabelOrientation(
    arrowData: ArrowIdentifierData,
    settings: ArrowsPluginSettings
): LabelOrientation {
    if (arrowData.labelOrientation) {
        return arrowData.labelOrientation;
    }
    const arrowType = arrowData.type || MARGIN;
    if (arrowType === MARGIN) {
        return settings.marginLabelOrientation ?? "vertical";
    }
    return "horizontal";
}

// -1: offscreen before the user's view
// 0: onscreen
// 1: offscreen after the user's view
export type OffscreenPosition = -1|0|1;

export function posToOffscreenPosition(view: EditorView, pos: number):OffscreenPosition {
    const viewport = view.viewport;

    if (pos < viewport.from) {
        return -1;
    }
    else if (pos > viewport.to) {
        return 1;
    }
    else {
        return 0;
    }
}

export function iterateCM6(workspace: Workspace, callback: (editor: EditorView) => unknown) {
    workspace.iterateAllLeaves(leaf => {
        leaf?.view instanceof MarkdownView &&
        (leaf.view.editor as any)?.cm instanceof EditorView &&
        callback((leaf.view.editor as any).cm);
    });
}
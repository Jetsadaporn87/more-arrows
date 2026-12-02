import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import { Workspace, MarkdownView } from "obsidian";
import { ARROW, MARGIN, NOARROW, BOX, arrowTypes, arrowPlugTypes } from "./consts";
import { ArrowsPluginSettings } from "./settings";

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
    label?: string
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
        track: 0,
        isBox: false
    };

    result.arrowArrowhead = result.isStart ? NOARROW : ARROW;

    // Allow removing the arrowhead from an end identifier
    // By inserting "no-arrow" to the end of the syntax, e.g. {test|no-arrow}
    if (result.isStart && options.length === 2 && arrowPlugTypes.contains(options[1])) {
        result.isStart = false;
    }
    
    // If we have only "box" as option (e.g., {arrow3|box}), treat it as an end identifier
    if (result.isStart && options.length === 2 && options[1] === BOX) {
        result.isStart = false;
    }

    let identifier = options.shift();
    
    // Check if identifier starts with "/" to indicate a closing tag for box
    if (identifier && identifier.startsWith("/")) {
        identifier = identifier.substring(1);
        result.isStart = false;
        result.isBoxClosing = true;
    }
    
    result.identifier = identifier ? identifier : "";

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

            const optionAsFloat = parseFloat(option);

            // Check if option contains "box" (e.g., "straight,box" or "box")
            if (option.contains(BOX)) {
                result.isBox = true;
                // Parse the type if it's combined (e.g., "straight,box")
                const parts = option.split(",");
                for (const part of parts) {
                    if (arrowTypes.contains(part)) {
                        result.type = part;
                    }
                }
            }
            else if (arrowTypes.contains(option)) {
                result.type = option;
            }
            else if (arrowPlugTypes.contains(option)) {
                result.arrowArrowhead = option;
            }
            else if (!isNaN(optionAsFloat) && (optionAsFloat % 1 === 0)) {
                result.track = optionAsFloat;
            }
            else if (!isNaN(optionAsFloat) && (optionAsFloat > 0) && (optionAsFloat < 1)) {
                result.opacity = optionAsFloat;
            }
            else {
                // Handle colors (can be two colors separated by comma for box)
                // e.g., "#1e90ff, #ffffff" or just "#1e90ff"
                if (option.contains(",")) {
                    const colors = option.split(",").map(c => c.trim());
                    if (!result.color) {
                        result.color = colors[0];
                        if (colors.length > 1) {
                            result.boxColor = colors[1];
                        }
                    }
                }
                else {
                    // Don't allow re-writing the color
                    // Ensures arrows keep the same color while the user is typing/adding
                    // more properties to the syntax
                    if (!result.color) {
                        result.color = option;
                    }
                }
            }
        }
    }
    else if (!result.isBoxClosing) {
        // For end identifiers (not box closing), allow box option and color
        for (const option of options) {
            if (option.contains(BOX)) {
                result.isBox = true;
                // Parse the type if it's combined (e.g., "straight,box")
                const parts = option.split(",");
                for (const part of parts) {
                    if (arrowTypes.contains(part)) {
                        result.type = part;
                    }
                }
            }
            else if (arrowPlugTypes.contains(option)) {
                result.arrowArrowhead = option;
            }
            else {
                // Handle colors for box border
                if (option.contains(",")) {
                    const colors = option.split(",").map(c => c.trim());
                    if (!result.color) {
                        result.color = colors[0];
                        if (colors.length > 1) {
                            result.boxColor = colors[1];
                        }
                    }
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
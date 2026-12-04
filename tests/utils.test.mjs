import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { loadTsModule } from "./helpers/loadTsModule.mjs";

const {
	arrowSourceToArrowIdentifierData,
	serializeArrowBoxClosingTag,
	serializeArrowStartTag,
	serializeArrowEndTag,
	getEffectiveLabelOrientation,
	colorToEffectiveColor,
	getStartEndMarkers
} = await loadTsModule("src/utils.ts");

function stripBraces(tag) {
	assert.ok(tag.startsWith("{") && tag.endsWith("}"), `Expected braced tag, got: ${tag}`);
	return tag.slice(1, -1);
}

describe("arrowSourceToArrowIdentifierData — start tags (legacy & key=value)", () => {
	test("parses basic legacy start tag with color and defaults", () => {
		const data = arrowSourceToArrowIdentifierData("a1|#1e90ff");
		assert.equal(data.identifier, "a1");
		assert.equal(data.isStart, true);
		assert.equal(data.color, "#1e90ff");
		assert.equal(data.boxColor, undefined);
		assert.equal(data.type, "margin");
		assert.equal(data.track, undefined);
		assert.equal(data.opacity, 1);
		assert.equal(data.isBox, false);
		assert.equal(data.arrowArrowhead, "no-arrow");
		assert.equal(data.lineStyle, undefined);
		assert.equal(data.label, undefined);
		assert.equal(data.labelOrientation, undefined);
	});

	test("parses legacy dual-color box tag with type, arrowhead, opacity, label, and orientation", () => {
		const data = arrowSourceToArrowIdentifierData(
			"flow1|#1e90ff, #60a5fa|straight,box|arrow|0.65|label:Main Flow|horizontal"
		);
		assert.equal(data.identifier, "flow1");
		assert.equal(data.isStart, true);
		assert.equal(data.color, "#1e90ff");
		assert.equal(data.boxColor, "#60a5fa");
		assert.equal(data.type, "straight");
		assert.equal(data.isBox, true);
		assert.equal(data.arrowArrowhead, "arrow");
		assert.equal(data.opacity, 0.65);
		assert.equal(data.label, "Main Flow");
		assert.equal(data.labelOrientation, "horizontal");
		assert.equal(data.track, undefined);
	});

	test("distinguishes omitted track (undefined) vs explicit legacy track 0 vs track=0", () => {
		const autoTrack = arrowSourceToArrowIdentifierData("a1|#ef4444|margin");
		assert.equal(autoTrack.track, undefined);

		const legacyZero = arrowSourceToArrowIdentifierData("a1|#ef4444|0");
		assert.equal(legacyZero.track, 0);

		const kvZero = arrowSourceToArrowIdentifierData("a1|#ef4444|track=0");
		assert.equal(kvZero.track, 0);

		const maxTrack = arrowSourceToArrowIdentifierData("a1|#ef4444|track=30");
		assert.equal(maxTrack.track, 30);

		const outOfRange = arrowSourceToArrowIdentifierData("a1|#ef4444|track=31");
		assert.equal(outOfRange.track, undefined);

		const negativeTrack = arrowSourceToArrowIdentifierData("a1|#ef4444|track=-1");
		assert.equal(negativeTrack.track, undefined);
	});

	test("parses key=value line styles (dashed, dotted, solid) and ignores invalid styles", () => {
		const dashed = arrowSourceToArrowIdentifierData("a1|red|style=dashed");
		assert.equal(dashed.lineStyle, "dashed");
		assert.equal(dashed.color, "red");

		const dotted = arrowSourceToArrowIdentifierData("a1|blue|style=dotted");
		assert.equal(dotted.lineStyle, "dotted");

		const solid = arrowSourceToArrowIdentifierData("a1|green|style=solid");
		assert.equal(solid.lineStyle, "solid");

		const invalid = arrowSourceToArrowIdentifierData("a1|style=wavy");
		assert.equal(invalid.lineStyle, undefined);
		assert.equal(invalid.color, undefined);
	});

	test("never treats unknown key=value tokens like foo=bar as CSS color", () => {
		const onlyUnknown = arrowSourceToArrowIdentifierData("a1|foo=bar");
		assert.equal(onlyUnknown.isStart, true);
		assert.equal(onlyUnknown.color, undefined);
		assert.equal(onlyUnknown.boxColor, undefined);

		const withColor = arrowSourceToArrowIdentifierData("a1|foo=bar|#123456|baz=qux");
		assert.equal(withColor.color, "#123456");
		assert.equal(withColor.boxColor, undefined);
	});

	test("parses orient=vertical, orient=horizontal, and bare orientation tokens", () => {
		const kvVert = arrowSourceToArrowIdentifierData("a1|red|label=Trip|orient=vertical");
		assert.equal(kvVert.label, "Trip");
		assert.equal(kvVert.labelOrientation, "vertical");

		const kvHoriz = arrowSourceToArrowIdentifierData("a1|red|label=Trip|orient=horizontal");
		assert.equal(kvHoriz.labelOrientation, "horizontal");

		const bareVert = arrowSourceToArrowIdentifierData("a1|red|label=Trip|vertical");
		assert.equal(bareVert.labelOrientation, "vertical");

		const bareHoriz = arrowSourceToArrowIdentifierData("a1|red|label=Trip|horizontal");
		assert.equal(bareHoriz.labelOrientation, "horizontal");

		const invalidOrient = arrowSourceToArrowIdentifierData("a1|orient=tilted");
		assert.equal(invalidOrient.labelOrientation, undefined);
		assert.equal(invalidOrient.color, undefined);
	});

	test("parses full key=value start tag (type, color, head, track, opacity, style, label, orient)", () => {
		const data = arrowSourceToArrowIdentifierData(
			"kv1|color=#ff0000, #ffeeee|type=diagonal,box|head=arrow|track=4|opacity=0.8|style=dotted|label=Step A|orient=horizontal"
		);
		assert.equal(data.identifier, "kv1");
		assert.equal(data.isStart, true);
		assert.equal(data.color, "#ff0000");
		assert.equal(data.boxColor, "#ffeeee");
		assert.equal(data.type, "diagonal");
		assert.equal(data.isBox, true);
		assert.equal(data.arrowArrowhead, "arrow");
		assert.equal(data.track, 4);
		assert.equal(data.opacity, 0.8);
		assert.equal(data.lineStyle, "dotted");
		assert.equal(data.label, "Step A");
		assert.equal(data.labelOrientation, "horizontal");
	});

	test("keeps box start tags with start-only options classified as start tags", () => {
		const withStyle = arrowSourceToArrowIdentifierData("b1|box|style=dashed");
		assert.equal(withStyle.isStart, true);
		assert.equal(withStyle.isBox, true);
		assert.equal(withStyle.lineStyle, "dashed");

		const withTrack = arrowSourceToArrowIdentifierData("b2|box|0");
		assert.equal(withTrack.isStart, true);
		assert.equal(withTrack.isBox, true);
		assert.equal(withTrack.track, 0);

		const withType = arrowSourceToArrowIdentifierData("b3|box|diagonal");
		assert.equal(withType.isStart, true);
		assert.equal(withType.isBox, true);
		assert.equal(withType.type, "diagonal");
	});
});

describe("arrowSourceToArrowIdentifierData — end tags & box closing", () => {
	test("parses {a1} as default end tag", () => {
		const data = arrowSourceToArrowIdentifierData("a1");
		assert.equal(data.identifier, "a1");
		assert.equal(data.isStart, false);
		assert.equal(data.isBox, false);
		assert.equal(data.isBoxClosing, undefined);
		assert.equal(data.arrowArrowhead, "arrow");
	});

	test("parses {a1|no-arrow} as end tag without arrowhead", () => {
		const data = arrowSourceToArrowIdentifierData("a1|no-arrow");
		assert.equal(data.identifier, "a1");
		assert.equal(data.isStart, false);
		assert.equal(data.isBox, false);
		assert.equal(data.arrowArrowhead, "no-arrow");
	});

	test("parses {a1|box} as box end tag", () => {
		const data = arrowSourceToArrowIdentifierData("a1|box");
		assert.equal(data.identifier, "a1");
		assert.equal(data.isStart, false);
		assert.equal(data.isBox, true);
		assert.equal(data.arrowArrowhead, "arrow");
		assert.equal(data.boxColor, undefined);
	});

	test("parses {a1|box|#fff} as colored box end tag", () => {
		const data = arrowSourceToArrowIdentifierData("a1|box|#fff");
		assert.equal(data.identifier, "a1");
		assert.equal(data.isStart, false);
		assert.equal(data.isBox, true);
		assert.equal(data.arrowArrowhead, "arrow");
		assert.equal(data.boxColor, "#fff");
	});

	test("parses {a1|box|no-arrow} as box end tag without arrowhead", () => {
		const data = arrowSourceToArrowIdentifierData("a1|box|no-arrow");
		assert.equal(data.identifier, "a1");
		assert.equal(data.isStart, false);
		assert.equal(data.isBox, true);
		assert.equal(data.arrowArrowhead, "no-arrow");
		assert.equal(data.boxColor, undefined);
	});

	test("parses {a1|box|no-arrow|#fff} as colored box end tag without arrowhead", () => {
		const data = arrowSourceToArrowIdentifierData("a1|box|no-arrow|#fff");
		assert.equal(data.identifier, "a1");
		assert.equal(data.isStart, false);
		assert.equal(data.isBox, true);
		assert.equal(data.arrowArrowhead, "no-arrow");
		assert.equal(data.boxColor, "#fff");
	});

	test("parses {/a1} as box closing tag", () => {
		const data = arrowSourceToArrowIdentifierData("/a1");
		assert.equal(data.identifier, "a1");
		assert.equal(data.isStart, false);
		assert.equal(data.isBoxClosing, true);
	});
});

describe("serializeArrowStartTag & serializeArrowEndTag", () => {
	test("serializes start tags omitting defaults and preserving track 0", () => {
		assert.equal(
			serializeArrowStartTag({
				identifier: "a1",
				color: "#1e90ff",
				type: "margin",
				lineStyle: "solid",
				arrowArrowhead: "no-arrow"
			}),
			"{a1|#1e90ff}"
		);

		assert.equal(
			serializeArrowStartTag({
				identifier: "a1",
				color: "#1e90ff",
				track: 0,
				lineStyle: "dashed"
			}),
			"{a1|#1e90ff|0|style=dashed}"
		);

		assert.equal(
			serializeArrowStartTag({
				identifier: "a2",
				color: "#1e90ff",
				boxColor: "#60a5fa",
				type: "straight",
				isBox: true,
				arrowArrowhead: "arrow",
				opacity: 0.7,
				lineStyle: "dotted",
				label: "Bus",
				labelOrientation: "horizontal"
			}, "vertical"),
			"{a2|#1e90ff, #60a5fa|straight,box|arrow|0.7|style=dotted|label=Bus|horizontal}"
		);
	});

	test("omits labelOrientation when matching defaultLabelOrientation or when label is empty", () => {
		assert.equal(
			serializeArrowStartTag(
				{
					identifier: "m1",
					color: "red",
					label: "Note",
					labelOrientation: "vertical"
				},
				"vertical"
			),
			"{m1|red|label=Note}"
		);

		assert.equal(
			serializeArrowStartTag(
				{
					identifier: "m2",
					color: "red",
					labelOrientation: "horizontal"
				},
				"vertical"
			),
			"{m2|red}"
		);
	});

	test("serializes all end tag variants cleanly", () => {
		assert.equal(serializeArrowEndTag({ identifier: "a1" }), "{a1}");
		assert.equal(
			serializeArrowEndTag({ identifier: "a1", arrowArrowhead: "no-arrow" }),
			"{a1|no-arrow}"
		);
		assert.equal(serializeArrowEndTag({ identifier: "a1", isBox: true }), "{a1|box}");
		assert.equal(
			serializeArrowEndTag({ identifier: "a1", isBox: true, boxColor: "#fff" }),
			"{a1|box|#fff}"
		);
		assert.equal(
			serializeArrowEndTag({ identifier: "a1", isBox: true, arrowArrowhead: "no-arrow" }),
			"{a1|box|no-arrow}"
		);
		assert.equal(
			serializeArrowEndTag({
				identifier: "a1",
				isBox: true,
				arrowArrowhead: "no-arrow",
				boxColor: "#fff"
			}),
			"{a1|box|no-arrow|#fff}"
		);
		assert.equal(
			serializeArrowEndTag({ identifier: "a1", isBox: false, boxColor: "#fff" }),
			"{a1}"
		);
	});

	test("round-trips start and end tags without losing fields", () => {
		const startCases = [
			{
				identifier: "rt1",
				color: "#ef4444",
				type: "margin",
				isBox: false,
				track: 0,
				arrowArrowhead: "no-arrow",
				opacity: 1,
				lineStyle: "dashed",
				label: "Fault",
				labelOrientation: "vertical"
			},
			{
				identifier: "rt2",
				color: "#1e90ff",
				boxColor: "#93c5fd",
				type: "diagonal",
				isBox: true,
				track: undefined,
				arrowArrowhead: "arrow",
				opacity: 0.75,
				lineStyle: "dotted",
				label: "Bypass",
				labelOrientation: "horizontal"
			},
			{
				identifier: "rt3",
				color: "#22c55e",
				type: "straight",
				isBox: true,
				track: 5,
				arrowArrowhead: "no-arrow",
				opacity: 1,
				lineStyle: undefined,
				label: undefined,
				labelOrientation: undefined
			}
		];

		for (const input of startCases) {
			const serialized = serializeArrowStartTag(input);
			const parsed = arrowSourceToArrowIdentifierData(stripBraces(serialized));
			assert.equal(parsed.isStart, true);
			assert.equal(parsed.identifier, input.identifier);
			assert.equal(parsed.color, input.color);
			assert.equal(parsed.boxColor, input.boxColor);
			assert.equal(parsed.type, input.type);
			assert.equal(parsed.isBox, input.isBox);
			assert.equal(parsed.track, input.track);
			assert.equal(parsed.arrowArrowhead, input.arrowArrowhead);
			assert.equal(parsed.opacity, input.opacity);
			assert.equal(parsed.lineStyle, input.lineStyle);
			assert.equal(parsed.label, input.label);
			assert.equal(parsed.labelOrientation, input.labelOrientation);
		}

		const endCases = [
			{ identifier: "e1", isBox: false, arrowArrowhead: "arrow", boxColor: undefined },
			{ identifier: "e2", isBox: false, arrowArrowhead: "no-arrow", boxColor: undefined },
			{ identifier: "e3", isBox: true, arrowArrowhead: "arrow", boxColor: undefined },
			{ identifier: "e4", isBox: true, arrowArrowhead: "arrow", boxColor: "#fff" },
			{ identifier: "e5", isBox: true, arrowArrowhead: "no-arrow", boxColor: undefined },
			{ identifier: "e6", isBox: true, arrowArrowhead: "no-arrow", boxColor: "#fff" }
		];

		for (const input of endCases) {
			const serialized = serializeArrowEndTag(input);
			const parsed = arrowSourceToArrowIdentifierData(stripBraces(serialized));
			assert.equal(parsed.isStart, false);
			assert.equal(parsed.identifier, input.identifier);
			assert.equal(parsed.isBox, input.isBox);
			assert.equal(parsed.arrowArrowhead, input.arrowArrowhead);
			assert.equal(parsed.boxColor, input.boxColor);
		}

		const closingSerialized = serializeArrowBoxClosingTag("  box-id  ");
		assert.equal(closingSerialized, "{/box-id}");
		const parsedClosing = arrowSourceToArrowIdentifierData(stripBraces(closingSerialized));
		assert.equal(parsedClosing.identifier, "box-id");
		assert.equal(parsedClosing.isBoxClosing, true);
		assert.equal(parsedClosing.isStart, false);
	});
});

describe("getEffectiveLabelOrientation & helper utilities", () => {
	const verticalSettings = {
		defaultArrowColor: "var(--text-normal)",
		diagonalArrowStyle: "fluid",
		userDefinedColors: "alarm: #ef4444\nmain: #1e90ff",
		marginLabelOrientation: "vertical",
		presets: []
	};

	const horizontalSettings = {
		...verticalSettings,
		marginLabelOrientation: "horizontal"
	};

	test("uses explicit per-arrow orientation over global settings", () => {
		const marginHorizontal = arrowSourceToArrowIdentifierData("a1|red|label=X|orient=horizontal");
		assert.equal(getEffectiveLabelOrientation(marginHorizontal, verticalSettings), "horizontal");

		const diagVertical = arrowSourceToArrowIdentifierData("a2|red|diagonal|label=Y|orient=vertical");
		assert.equal(getEffectiveLabelOrientation(diagVertical, horizontalSettings), "vertical");
	});

	test("falls back to marginLabelOrientation for margin arrows and horizontal for non-margin arrows", () => {
		const marginAuto = arrowSourceToArrowIdentifierData("m1|red|label=M");
		assert.equal(getEffectiveLabelOrientation(marginAuto, verticalSettings), "vertical");
		assert.equal(getEffectiveLabelOrientation(marginAuto, horizontalSettings), "horizontal");

		const diagonalAuto = arrowSourceToArrowIdentifierData("d1|red|diagonal|label=D");
		assert.equal(getEffectiveLabelOrientation(diagonalAuto, verticalSettings), "horizontal");

		const straightAuto = arrowSourceToArrowIdentifierData("s1|red|straight|label=S");
		assert.equal(getEffectiveLabelOrientation(straightAuto, verticalSettings), "horizontal");
	});

	test("resolves user-defined colors and start/end markers", () => {
		assert.equal(colorToEffectiveColor("alarm", verticalSettings), "#ef4444");
		assert.equal(colorToEffectiveColor("#abcdef", verticalSettings), "#abcdef");
		assert.equal(colorToEffectiveColor(undefined, verticalSettings), "var(--text-normal)");

		assert.deepEqual(getStartEndMarkers("no-arrow", "arrow"), {
			startMarker: "disc",
			endMarker: "arrow"
		});
		assert.deepEqual(getStartEndMarkers("arrow", "no-arrow"), {
			startMarker: "arrow",
			endMarker: "disc"
		});
	});
});

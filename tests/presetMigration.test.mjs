import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { loadTsModule } from "./helpers/loadTsModule.mjs";

const {
	DEFAULT_PRESETS,
	DEFAULT_SETTINGS,
	migratePresets,
	normalizeLoadedSettings
} = await loadTsModule("src/settings.ts");

const { default: ArrowsPlugin } = await loadTsModule("src/main.ts");

function createPluginWithStorage(initialData) {
	let stored = initialData;
	const plugin = Object.create(ArrowsPlugin.prototype);
	plugin.loadData = async () => (stored === undefined ? undefined : structuredClone(stored));
	plugin.saveData = async (next) => {
		stored = structuredClone(next);
	};
	return {
		plugin,
		getStored: () => stored
	};
}

describe("preset migration (migratePresets / normalizeLoadedSettings)", () => {
	test("migrates missing presets on fresh install and legacy V1 data to cloned DEFAULT_PRESETS", () => {
		for (const legacyData of [null, undefined, {}, { defaultArrowColor: "#ff0000" }]) {
			const settings = normalizeLoadedSettings(legacyData);
			assert.deepEqual(settings.presets, DEFAULT_PRESETS);
			assert.notEqual(settings.presets, DEFAULT_PRESETS);
			assert.notEqual(settings.presets[0], DEFAULT_PRESETS[0]);
		}

		const legacyWithCustomColor = normalizeLoadedSettings({
			defaultArrowColor: "#ff0000",
			diagonalArrowStyle: "arc",
			marginLabelOrientation: "horizontal"
		});
		assert.equal(legacyWithCustomColor.defaultArrowColor, "#ff0000");
		assert.equal(legacyWithCustomColor.diagonalArrowStyle, "arc");
		assert.equal(legacyWithCustomColor.marginLabelOrientation, "horizontal");
		assert.deepEqual(legacyWithCustomColor.presets, DEFAULT_PRESETS);
	});

	test("migrates invalid non-array and corrupted preset arrays to defaults", () => {
		const invalidValues = [
			null,
			undefined,
			"main-flow",
			42,
			true,
			{ id: "main-flow" },
			[null],
			["not-a-preset"],
			[{}],
			[{ id: "", name: "Empty ID", color: "#fff", arrowType: "margin", lineStyle: "solid", arrowhead: "default" }],
			[{ id: "p1", name: "   ", color: "#fff", arrowType: "margin", lineStyle: "solid", arrowhead: "default" }],
			[{ id: "p1", name: "No Color", color: "", arrowType: "margin", lineStyle: "solid", arrowhead: "default" }],
			[{ id: "p1", name: "Bad Type", color: "#fff", arrowType: "zigzag", lineStyle: "solid", arrowhead: "default" }]
		];

		for (const invalidPresets of invalidValues) {
			const migrated = migratePresets(invalidPresets);
			assert.deepEqual(migrated, DEFAULT_PRESETS);
			assert.notEqual(migrated, DEFAULT_PRESETS);
		}
	});

	test("preserves an intentionally empty preset array across normalization", () => {
		const migrated = migratePresets([]);
		assert.deepEqual(migrated, []);

		const settings = normalizeLoadedSettings({
			defaultArrowColor: "#1e90ff",
			presets: []
		});
		assert.deepEqual(settings.presets, []);
		assert.equal(settings.defaultArrowColor, "#1e90ff");
	});

	test("preserves and clones valid custom presets without mutating inputs or defaults", () => {
		const input = [
			{
				id: "custom-1",
				name: "  Signal Path  ",
				color: " #22c55e ",
				boxColor: " #86efac ",
				arrowType: "straight, box",
				lineStyle: "dashed",
				arrowhead: "double",
				labelOrientation: "horizontal"
			},
			{
				id: "custom-2",
				name: "Minimal",
				color: "orange",
				arrowType: "margin"
			}
		];

		const normalized = migratePresets(input);
		assert.deepEqual(normalized, [
			{
				id: "custom-1",
				name: "Signal Path",
				color: "#22c55e",
				boxColor: "#86efac",
				arrowType: "straight,box",
				lineStyle: "dashed",
				arrowhead: "double",
				labelOrientation: "horizontal"
			},
			{
				id: "custom-2",
				name: "Minimal",
				color: "orange",
				arrowType: "margin",
				lineStyle: "solid",
				arrowhead: "default"
			}
		]);

		normalized[0].name = "Mutated";
		assert.equal(input[0].name, "  Signal Path  ");
		assert.equal(DEFAULT_SETTINGS.presets.length, DEFAULT_PRESETS.length);
	});
});

describe("ArrowsPlugin.loadSettings reload regression", () => {
	test("migrates missing/invalid presets on load, then keeps intentionally empty array empty after save + reload", async () => {
		// 1. Legacy V1 data without presets migrates to defaults
		const { plugin: firstInstance, getStored } = createPluginWithStorage({
			defaultArrowColor: "#0ea5e9"
		});
		await firstInstance.loadSettings();
		assert.equal(firstInstance.settings.defaultArrowColor, "#0ea5e9");
		assert.deepEqual(firstInstance.settings.presets, DEFAULT_PRESETS);

		// 2. User intentionally deletes all presets and saves
		firstInstance.settings.presets = [];
		await firstInstance.saveSettings();
		assert.deepEqual(getStored().presets, []);

		// 3. Reloading plugin from saved data keeps presets empty instead of restoring defaults
		const secondInstance = Object.create(ArrowsPlugin.prototype);
		secondInstance.loadData = async () => structuredClone(getStored());
		await secondInstance.loadSettings();
		assert.deepEqual(secondInstance.settings.presets, []);
		assert.equal(secondInstance.settings.defaultArrowColor, "#0ea5e9");
	});

	test("recovers from invalid persisted presets field in data.json on reload", async () => {
		const { plugin } = createPluginWithStorage({
			defaultArrowColor: "#ef4444",
			presets: "corrupted"
		});
		await plugin.loadSettings();
		assert.equal(plugin.settings.defaultArrowColor, "#ef4444");
		assert.deepEqual(plugin.settings.presets, DEFAULT_PRESETS);
		assert.equal(plugin.settings.showHeaderManagerButton, true);
	});

	test("defaults showHeaderManagerButton to true when missing/invalid and preserves explicit false across reload", async () => {
		assert.equal(normalizeLoadedSettings({}).showHeaderManagerButton, true);
		assert.equal(normalizeLoadedSettings({ showHeaderManagerButton: "yes" }).showHeaderManagerButton, true);
		assert.equal(normalizeLoadedSettings({ showHeaderManagerButton: false }).showHeaderManagerButton, false);

		const { plugin: first, getStored } = createPluginWithStorage({});
		await first.loadSettings();
		assert.equal(first.settings.showHeaderManagerButton, true);
		first.settings.showHeaderManagerButton = false;
		await first.saveSettings();

		const second = Object.create(ArrowsPlugin.prototype);
		second.loadData = async () => structuredClone(getStored());
		await second.loadSettings();
		assert.equal(second.settings.showHeaderManagerButton, false);
	});
});

import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import esbuild from "esbuild";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "../..");

// Polyfill Obsidian's runtime String.prototype.contains and Array.prototype.contains
if (typeof String.prototype.contains !== "function") {
	Object.defineProperty(String.prototype, "contains", {
		value(searchString, position) {
			return this.includes(searchString, position);
		},
		writable: true,
		configurable: true,
		enumerable: false
	});
}

if (typeof Array.prototype.contains !== "function") {
	Object.defineProperty(Array.prototype, "contains", {
		value(searchElement, fromIndex) {
			return this.includes(searchElement, fromIndex);
		},
		writable: true,
		configurable: true,
		enumerable: false
	});
}

const STUB_EXTERNAL_CONTENTS = `
class StubClass {}
class StubCompartment {
	of(ext) { return ext; }
	reconfigure(ext) { return ext; }
}
const stubCallable = function Stub() {};
const stubFactory = {
	define: () => ({ of: (v) => v }),
	fromClass: () => ({ extension: [] })
};
const baseExports = {
	__esModule: false,
	Plugin: StubClass,
	PluginSettingTab: StubClass,
	Modal: StubClass,
	Notice: StubClass,
	Setting: StubClass,
	MarkdownView: StubClass,
	MarkdownRenderChild: StubClass,
	Workspace: StubClass,
	EditorView: StubClass,
	EditorState: StubClass,
	WidgetType: StubClass,
	Decoration: {
		mark: () => ({}),
		replace: () => ({}),
		widget: () => ({}),
		none: {}
	},
	RangeSetBuilder: StubClass,
	Compartment: StubCompartment,
	Facet: stubFactory,
	StateEffect: stubFactory,
	ViewPlugin: stubFactory,
	syntaxTree: () => ({ resolveInner: () => ({ name: "" }) }),
	foldedRanges: () => ({ iter: () => ({ value: null, next() {} }) }),
	debounce: (fn) => fn
};
module.exports = new Proxy(baseExports, {
	get(target, prop) {
		if (prop in target) return target[prop];
		if (typeof prop === "symbol") return undefined;
		return stubCallable;
	}
});
`;

const stubExternalsPlugin = {
	name: "stub-obsidian-and-codemirror",
	setup(build) {
		build.onResolve({ filter: /^(obsidian|electron|@codemirror\/.*)$/ }, (args) => ({
			path: args.path,
			namespace: "test-stub"
		}));
		build.onLoad({ filter: /.*/, namespace: "test-stub" }, () => ({
			contents: STUB_EXTERNAL_CONTENTS,
			loader: "js"
		}));
	}
};

const moduleCache = new Map();

/**
 * Bundles a TypeScript module under `src/` in memory using esbuild (stubbing
 * `obsidian` and `@codemirror/*` externals) and returns its exports.
 *
 * @param {string} targetPath Path relative to repo root (e.g. "src/utils.ts") or absolute path.
 * @returns {Promise<Record<string, any>>}
 */
export async function loadTsModule(targetPath) {
	const absPath = path.isAbsolute(targetPath)
		? targetPath
		: path.resolve(REPO_ROOT, targetPath);

	if (moduleCache.has(absPath)) {
		return moduleCache.get(absPath);
	}

	const result = await esbuild.build({
		entryPoints: [absPath],
		bundle: true,
		write: false,
		format: "cjs",
		platform: "node",
		target: "es2021",
		plugins: [stubExternalsPlugin]
	});

	if (!result.outputFiles || result.outputFiles.length === 0) {
		throw new Error(`esbuild produced no output for ${absPath}`);
	}

	const code = result.outputFiles[0].text;
	const mod = { exports: {} };
	const localRequire = createRequire(absPath);
	const executor = new Function(
		"exports",
		"require",
		"module",
		"__filename",
		"__dirname",
		code
	);

	executor(mod.exports, localRequire, mod, absPath, path.dirname(absPath));
	moduleCache.set(absPath, mod.exports);
	return mod.exports;
}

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

const sharedCmState = await import("@codemirror/state");
const sharedCmCommands = await import("@codemirror/commands");

const STUB_EXTERNAL_CONTENTS = `
const { Compartment: CmCompartment, Facet: CmFacet } = require("@codemirror/state");
const makeStubEl = (tagName = "div", opts = {}) => {
	const classes = new Set(String(opts.cls || "").split(/\s+/).filter(Boolean));
	const attrs = Object.assign({}, opts.attr || {});
	const listeners = {};
	const el = {
		tagName: String(tagName).toUpperCase(),
		children: [],
		textContent: opts.text !== undefined ? String(opts.text) : "",
		value: "",
		disabled: false,
		type: "",
		style: {},
		get className() { return Array.from(classes).join(" "); },
		set className(v) {
			classes.clear();
			for (const c of String(v || "").split(/\s+/).filter(Boolean)) classes.add(c);
		},
		classList: {
			add(...cs) { for (const c of cs) if (c) classes.add(c); },
			remove(...cs) { for (const c of cs) classes.delete(c); },
			toggle(c, force) {
				if (force === undefined) {
					if (classes.has(c)) classes.delete(c);
					else classes.add(c);
				} else if (force) classes.add(c);
				else classes.delete(c);
			},
			contains(c) { return classes.has(c); }
		},
		empty() { this.children.length = 0; this.textContent = ""; },
		addClass(c) { this.classList.add(c); return this; },
		removeClass(c) { this.classList.remove(c); return this; },
		toggleClass(c, force) { this.classList.toggle(c, force); return this; },
		setAttribute(k, v) { attrs[String(k)] = String(v); },
		getAttribute(k) { return k in attrs ? attrs[String(k)] : null; },
		querySelectorAll(sel) {
			const cls = sel.startsWith(".") ? sel.slice(1) : null;
			const out = [];
			const walk = (node) => {
				for (const ch of node.children || []) {
					if (cls ? ch.classList?.contains(cls) : ch.tagName === String(sel).toUpperCase()) {
						out.push(ch);
					}
					walk(ch);
				}
			};
			walk(this);
			return out;
		},
		createEl(tag, childOpts = {}) {
			const child = makeStubEl(tag, childOpts);
			this.children.push(child);
			return child;
		},
		createDiv(childOpts = {}) { return this.createEl("div", childOpts); },
		createSpan(childOpts = {}) { return this.createEl("span", childOpts); },
		addEventListener(type, fn) {
			if (!listeners[type]) listeners[type] = [];
			listeners[type].push(fn);
		},
		dispatchEvent(ev) {
			const type = typeof ev === "string" ? ev : ev?.type;
			const eventObj = typeof ev === "object" && ev !== null ? ev : { type };
			if (type === "click" && typeof this.onclick === "function") this.onclick(eventObj);
			for (const fn of listeners[type] || []) fn(eventObj);
			return true;
		},
		click(ev = { clientX: 0, clientY: 0 }) {
			return this.dispatchEvent({ type: "click", ...ev });
		},
		set onclick(fn) { this._onclick = fn; },
		get onclick() { return this._onclick; }
	};
	return el;
};
class StubModal {
	constructor(app) {
		this.app = app;
		this.contentEl = makeStubEl("div");
		this.closed = false;
	}
	open() {
		this.closed = false;
		if (typeof this.onOpen === "function") this.onOpen();
	}
	close() {
		this.closed = true;
		if (typeof this.onClose === "function") this.onClose();
	}
}
class StubSetting {
	constructor(containerEl) {
		const root = containerEl && typeof containerEl.createDiv === "function" ? containerEl : makeStubEl("div");
		this.settingEl = root.createDiv({ cls: "setting-item" });
		const infoEl = this.settingEl.createDiv({ cls: "setting-item-info" });
		this.nameEl = infoEl.createDiv({ cls: "setting-item-name" });
		this.descEl = infoEl.createDiv({ cls: "setting-item-description" });
		this.controlEl = this.settingEl.createDiv({ cls: "setting-item-control" });
	}
	setName(name) { this.nameEl.textContent = String(name ?? ""); return this; }
	setDesc(desc) { this.descEl.textContent = String(desc ?? ""); return this; }
	addButton(cb) {
		const buttonEl = this.controlEl.createEl("button");
		const api = {
			buttonEl,
			setButtonText(text) { buttonEl.textContent = String(text ?? ""); return this; },
			setCta() { buttonEl.addClass("mod-cta"); return this; },
			setWarning() { buttonEl.addClass("mod-warning"); return this; },
			onClick(fn) { buttonEl.addEventListener("click", fn); return this; }
		};
		cb(api);
		return this;
	}
	addText(cb) {
		const inputEl = this.controlEl.createEl("input");
		const api = {
			inputEl,
			setPlaceholder(p) { inputEl.placeholder = String(p ?? ""); return this; },
			setValue(v) { inputEl.value = String(v ?? ""); return this; },
			onChange(fn) { inputEl._onChange = fn; return this; },
			triggerInput(v) { inputEl.value = String(v ?? ""); inputEl._onChange?.(inputEl.value); }
		};
		cb(api);
		return this;
	}
	addDropdown(cb) {
		const selectEl = this.controlEl.createEl("select");
		const options = [];
		const api = {
			selectEl,
			options,
			value: "",
			addOption(k, label) { options.push({ key: k, label }); return this; },
			setValue(v) { this.value = String(v ?? ""); selectEl.value = this.value; return this; },
			onChange(fn) { selectEl._onChange = fn; return this; }
		};
		cb(api);
		return this;
	}
	addToggle(cb) {
		const toggleEl = this.controlEl.createEl("input");
		const api = {
			toggleEl,
			value: false,
			setValue(v) { this.value = Boolean(v); return this; },
			onChange(fn) { toggleEl._onChange = fn; return this; }
		};
		cb(api);
		return this;
	}
}
class StubClass {}
class StubMarkdownView extends StubClass {
	static [Symbol.hasInstance](instance) {
		return (
			(typeof instance === "object" && instance !== null && Object.prototype.isPrototypeOf.call(StubMarkdownView.prototype, instance)) ||
			Boolean(instance && instance.__isMarkdownView)
		);
	}
}
const stubNoticeList = globalThis.__maTestNotices ?? (globalThis.__maTestNotices = []);
class StubNotice {
	constructor(message) {
		const msg = String(message ?? "");
		StubNotice.messages.push(msg);
	}
}
StubNotice.messages = stubNoticeList;
class StubMenuItem {
	constructor(menu) {
		this._menu = menu;
		this.title = "";
		this.icon = "";
		this._onClick = null;
	}
	setTitle(title) { this.title = String(title ?? ""); return this; }
	setIcon(icon) { this.icon = String(icon ?? ""); return this; }
	onClick(cb) { this._onClick = cb; return this; }
	trigger() { if (this._onClick) this._onClick(); }
}
const StubMenu = globalThis.__maSharedMenuClass ?? (globalThis.__maSharedMenuClass = class StubMenu {
	constructor() {
		this.items = [];
		this.lastPosition = null;
		StubMenu.instances.push(this);
	}
	addItem(cb) {
		const item = new StubMenuItem(this);
		cb(item);
		this.items.push(item);
		return this;
	}
	addSeparator() {
		this.items.push({ isSeparator: true });
		return this;
	}
	showAtPosition(pos) { this.lastPosition = pos; return this; }
	showAtMouseEvent(ev) {
		this.lastPosition = { x: ev?.clientX ?? 0, y: ev?.clientY ?? 0 };
		return this;
	}
});
if (!StubMenu.instances) {
	StubMenu.instances = [];
}
globalThis.__maTestMenus = StubMenu.instances;
const StubEditorView = globalThis.__maStubEditorView ?? (globalThis.__maStubEditorView = (() => {
	class StubEV {}
	const tagExt = (tag, extra) => Object.assign([], { __maExt: tag, ...extra });
	StubEV.editable = CmFacet.define({ combine: (v) => (v.length ? v[0] : true) });
	StubEV.inputHandler = CmFacet.define();
	StubEV.updateListener = {
		of: (listener) => tagExt("updateListener", { listener })
	};
	StubEV.domEventHandlers = (handlers) => tagExt("domEventHandlers", { handlers });
	StubEV.decorations = { from: () => [] };
	StubEV.scrollIntoView = () => ({});
	return StubEV;
})());
const stubDecoSet = { map: () => stubDecoSet };
class StubCompartment extends CmCompartment {}
const stubCallable = function Stub() {};
const stubFactory = {
	define: () => ({ of: (v) => v }),
	fromClass: () => ({ extension: [] })
};
const baseExports = {
	__esModule: false,
	Plugin: StubClass,
	PluginSettingTab: StubClass,
	Modal: StubModal,
	Menu: StubMenu,
	Notice: StubNotice,
	Setting: StubSetting,
	MarkdownView: StubMarkdownView,
	MarkdownRenderChild: StubClass,
	Workspace: StubClass,
	Platform: {
		get isMobile() {
			return Boolean(globalThis.__maTestPlatform?.isMobile ?? false);
		},
		get isDesktop() {
			return !this.isMobile;
		},
		get isDesktopApp() {
			return !this.isMobile;
		},
		get isMobileApp() {
			return this.isMobile;
		},
		get isIosApp() {
			return Boolean(globalThis.__maTestPlatform?.isIosApp ?? false);
		},
		isAndroidApp: false,
		isMacOS: true
	},
	editorLivePreviewField: {},
	EditorView: StubEditorView,
	EditorState: StubClass,
	WidgetType: StubClass,
	Decoration: {
		mark: () => ({ range: () => ({}) }),
		replace: () => ({ range: () => ({}) }),
		widget: () => ({ range: () => ({}) }),
		set: () => stubDecoSet,
		none: stubDecoSet
	},
	RangeSetBuilder: StubClass,
	Compartment: StubCompartment,
	Facet: stubFactory,
	StateEffect: stubFactory,
	StateField: { define: () => ({}) },
	ViewPlugin: stubFactory,
	keymap: { of: (bindings) => Object.assign([], { __maExt: "keymap", bindings }) },
	syntaxTree: () => ({ resolveInner: () => ({ name: "" }) }),
	foldedRanges: (state) => (typeof state?.__foldedRangesBetween === "function"
		? { iter: () => ({ value: null, next() {} }), between: state.__foldedRangesBetween }
		: { iter: () => ({ value: null, next() {} }), between: () => {} }),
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
		build.onResolve({ filter: /^@codemirror\/(commands|state)$/ }, (args) => ({
			path: args.path,
			external: true
		}));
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
	const baseRequire = createRequire(absPath);
	const localRequire = (specifier) => {
		if (specifier === "@codemirror/state") return sharedCmState;
		if (specifier === "@codemirror/commands") return sharedCmCommands;
		return baseRequire(specifier);
	};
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

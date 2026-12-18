/**
 * Client-half guard: materialize client.js exactly the way the Host's module
 * loader does — `factory(require)` with NO `module` / `exports` in scope — and
 * exercise the pure helpers, the registration, and the "never break the app"
 * rules of apply() without a DOM.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, "..", "client.js"), "utf8");

/** Stub React: the factory only reads these names at module scope. */
class StubComponent {}
const reactStub = Object.freeze({
	Component: StubComponent,
	useCallback: (fn) => fn,
	useEffect: () => {},
	useMemo: (fn) => fn(),
	useRef: (v) => ({ current: v }),
	useState: (v) => [v, () => {}],
	useSyncExternalStore: (_s, get) => get(),
	createElement: () => null,
});

/** Run the bundle's top-level script the way the browser does and capture its registration. */
function materialize(language = "zh-CN") {
	let registered = null;
	const window = { __ModuleLoader__: { load: (spec) => { registered = spec; } } };
	const navigator = { language };
	// `new Function` gives the factory a scope without `module`/`exports`,
	// matching `registered.factory(makeRequire(...))` in dsh-client-modules.
	new Function("window", "navigator", source)(window, navigator);
	assert.ok(registered, "bundle did not call window.__ModuleLoader__.load");
	assert.equal(registered.id, "dsh-file-tree");
	const exports = registered.factory((name) => {
		if (name === "react") return reactStub;
		throw new Error("unexpected require: " + name);
	});
	return exports;
}

const tree = {
	name: "proj", type: "root", size: 100, files: 5, dirs: 2, mtime: null, hidden: false,
	children: [
		{ name: "src", type: "dir", size: 60, files: 3, dirs: 1, mtime: 1, hidden: false, children: [
			{ name: "b.js", type: "file", size: 50, files: 1, dirs: 0, mtime: 2, hidden: false },
			{ name: "a.js", type: "file", size: 5, files: 1, dirs: 0, mtime: 3, hidden: false },
			{ name: "nested", type: "dir", size: 5, files: 1, dirs: 0, mtime: 4, hidden: false, children: [
				{ name: "deep.js", type: "file", size: 5, files: 1, dirs: 0, mtime: 5, hidden: false },
			] },
		] },
		{ name: "z.md", type: "file", size: 30, files: 1, dirs: 0, mtime: 6, hidden: false },
		{ name: ".env", type: "file", size: 10, files: 1, dirs: 0, mtime: 7, hidden: true },
	],
};

test("client bundle materializes under the Host loader contract and exports its plugin surface", () => {
	const mod = materialize();
	for (const key of ["apply", "fmtSize", "sortChildren", "flattenTree", "matchPaths", "layoutTreemap", "nodeAt", "fileKind", "defaultExpanded", "translator", "errorText"]) {
		assert.equal(typeof mod[key], "function", "exports." + key + " missing");
	}
	assert.equal(typeof mod.BUILD, "string");
	assert.equal(mod.ROUTE, "/dsh-file-tree");
	assert.deepEqual([...mod.inject], ["slots"]);
	assert.match(mod.BUILD, /^\d{4}-\d{2}-\d{2}\.\d+$/);
	// Keep the Host and Client build stamps in lockstep (diagnostics compare them).
	const host = fs.readFileSync(path.join(here, "..", "index.js"), "utf8");
	assert.equal(host.match(/export const BUILD = "([^"]+)"/)[1], mod.BUILD, "index.js BUILD differs from client.js BUILD");
});

test("zh and en dictionaries cover the same keys and the tab label follows the locale", () => {
	const zhMod = materialize("zh-CN");
	const enMod = materialize("en-US");
	assert.deepEqual(Object.keys(zhMod.LOCALES.zh).sort(), Object.keys(enMod.LOCALES.en).sort());
	assert.equal(zhMod.translator(null)("view.label"), "文件树");
	assert.equal(enMod.translator(null)("view.label"), "File Tree");
	assert.equal(zhMod.translator(null)("unknown.key"), "unknown.key", "an unknown key comes back as itself");
	assert.equal(zhMod.translator(null)("row.items", { files: "3", dirs: "1" }), "3 个文件 · 1 个文件夹");
	assert.equal(zhMod.translator((key) => { throw new Error("locale service down"); })("view.label"), "文件树", "a failing locale service falls back to the embedded table");
	assert.equal(zhMod.errorText({ code: "NO_PROJECT", message: "x" }), zhMod.LOCALES.zh["error.NO_PROJECT"]);
	assert.equal(zhMod.errorText({ code: "WEIRD", message: "boom" }), "操作失败：boom");
	assert.equal(zhMod.errorText(null), "");
});

test("fmtSize and fileKind", () => {
	const mod = materialize();
	assert.equal(mod.fmtSize(0), "0 B");
	assert.equal(mod.fmtSize(1023), "1023 B");
	assert.equal(mod.fmtSize(1024), "1.00 KB");
	assert.equal(mod.fmtSize(15360), "15.0 KB");
	assert.equal(mod.fmtSize(1024 * 1024 * 3.5), "3.50 MB");
	assert.equal(mod.fmtSize(-5), "0 B");
	assert.equal(mod.fmtSize(Number.NaN), "0 B");
	assert.equal(mod.fileKind("a.tsx"), "code");
	assert.equal(mod.fileKind("Dockerfile"), "doc");
	assert.equal(mod.fileKind("x.YAML"), "data");
	assert.equal(mod.fileKind("img.PNG"), "image");
	assert.equal(mod.fileKind("app.tar.gz"), "archive");
	assert.equal(mod.fileKind("lib.dylib"), "binary");
	assert.equal(mod.fileKind("noext"), "other");
});

test("sortChildren: directories first, then by name or by size", () => {
	const mod = materialize();
	const children = tree.children[0].children;
	assert.deepEqual(mod.sortChildren(children, "name").map((c) => c.name), ["nested", "a.js", "b.js"]);
	assert.deepEqual(mod.sortChildren(children, "size").map((c) => c.name), ["nested", "b.js", "a.js"]);
	assert.deepEqual(mod.sortChildren(tree.children, "size").map((c) => c.name), ["src", "z.md", ".env"]);
	assert.equal(children.map((c) => c.name).join(), "b.js,a.js,nested", "sortChildren never mutates its input");
});

test("defaultExpanded opens the root and the first level of folders", () => {
	const mod = materialize();
	const open = mod.defaultExpanded(tree, 1);
	assert.equal(open.has(""), true);
	assert.equal(open.has("src"), true);
	assert.equal(open.has("src/nested"), false);
	assert.equal(mod.defaultExpanded(tree, 2).has("src/nested"), true);
});

test("matchPaths marks matching rows and their ancestors", () => {
	const mod = materialize();
	assert.equal(mod.matchPaths(tree, ""), null, "no query matches everything");
	const hits = mod.matchPaths(tree, "deep");
	assert.deepEqual([...hits].sort(), ["", "src", "src/nested", "src/nested/deep.js"]);
	assert.equal(mod.matchPaths(tree, "zzz").size, 0);
});

test("flattenTree: expansion, hidden entries, search dimming and parent-relative shares", () => {
	const mod = materialize();
	const all = new Set(["", "src", "src/nested"]);
	const rows = mod.flattenTree(tree, all, { sort: "name", showHidden: false, hits: null, query: "" });
	assert.deepEqual(rows.map((r) => r.path), ["src", "src/nested", "src/nested/deep.js", "src/a.js", "src/b.js", "z.md"]);
	assert.equal(rows.some((r) => r.name === ".env"), false, "hidden entries stay out unless asked");
	assert.equal(rows[0].share, 0.6, "src is 60 of the root's 100");
	assert.equal(rows[2].share, 1, "deep.js is everything inside nested");
	assert.equal(rows[3].depth, 1);
	assert.equal(rows[0].match, false);
	const withHidden = mod.flattenTree(tree, all, { sort: "name", showHidden: true, hits: null, query: "" });
	assert.equal(withHidden.some((r) => r.name === ".env"), true);
	const collapsed = mod.flattenTree(tree, new Set([""]), { sort: "size", showHidden: false, hits: null, query: "" });
	assert.deepEqual(collapsed.map((r) => r.path), ["src", "z.md"]);
	// Search keeps the way to a hit: the folders on it are dimmed, the hit is highlighted.
	const hits = mod.matchPaths(tree, "deep");
	const searched = mod.flattenTree(tree, new Set([""]), { sort: "name", showHidden: false, hits, query: "deep" });
	assert.deepEqual(searched.map((r) => [r.path, r.dim, r.match]), [["src", true, false], ["src/nested", true, false], ["src/nested/deep.js", false, true]]);
});

test("layoutTreemap: tiles cover the rectangle exactly, never overlap, and stay inside", () => {
	const mod = materialize();
	const items = [{ name: "a", weight: 50 }, { name: "b", weight: 30 }, { name: "c", weight: 15 }, { name: "d", weight: 4 }, { name: "e", weight: 1 }];
	const rect = { x: 0, y: 0, w: 400, h: 300 };
	const tiles = mod.layoutTreemap(items, rect);
	assert.equal(tiles.length, 5);
	const total = tiles.reduce((s, t) => s + t.w * t.h, 0);
	assert.ok(Math.abs(total - rect.w * rect.h) < 1e-6, "areas sum to the rectangle: " + total);
	for (const t of tiles) {
		assert.ok(t.x >= -1e-9 && t.y >= -1e-9 && t.x + t.w <= rect.w + 1e-6 && t.y + t.h <= rect.h + 1e-6, "tile inside: " + t.name);
		assert.ok(t.w >= 0 && t.h >= 0);
	}
	for (let i = 0; i < tiles.length; i += 1) {
		for (let j = i + 1; j < tiles.length; j += 1) {
			const a = tiles[i], b = tiles[j];
			const overlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
			const overlapY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
			assert.ok(overlap <= 1e-6 || overlapY <= 1e-6, "tiles " + a.name + " and " + b.name + " overlap");
		}
	}
	// Degenerate inputs answer with an empty layout instead of throwing.
	assert.deepEqual(mod.layoutTreemap([], rect), []);
	assert.deepEqual(mod.layoutTreemap([{ weight: 0 }, { weight: 0 }], rect), []);
	assert.deepEqual(mod.layoutTreemap(items, { x: 0, y: 0, w: 0, h: 10 }), []);
	// A big-family layout still covers the rectangle.
	const many = Array.from({ length: 400 }, (_, i) => ({ name: "f" + i, weight: (i * 7919) % 1000 + 1 }));
	const big = mod.layoutTreemap(many, { x: 0, y: 0, w: 1000, h: 600 });
	assert.equal(big.length, 400);
	assert.ok(Math.abs(big.reduce((s, t) => s + t.w * t.h, 0) - 600000) < 1e-3);
});

test("nodeAt walks the zoom path", () => {
	const mod = materialize();
	assert.equal(mod.nodeAt(tree, []), tree);
	assert.equal(mod.nodeAt(tree, ["src", "nested"]).name, "nested");
	assert.equal(mod.nodeAt(tree, ["nope"]), null);
});

test("apply registers one conversation.view tab after Trajectory and never throws", () => {
	const mod = materialize();
	const warnings = [];
	const originalWarn = console.warn;
	console.warn = (...args) => warnings.push(args.join(" "));
	globalThis.__DSH_FILE_TREE_APPLIED__ = false;
	try {
		// No slot service: warn and leave the app alone.
		mod.apply({});
		mod.apply({ slots: null });
		mod.apply({ slots: { register() {} } });
		assert.equal(globalThis.__DSH_FILE_TREE_APPLIED__, false);
		assert.ok(warnings.some((w) => w.includes("slot service unavailable")));
		// A registration that throws must not escape either.
		mod.apply({ effect: (fn) => fn(), slots: { inject() { throw new Error("slot changed"); }, register() { throw new Error("no"); } } });
		assert.equal(globalThis.__DSH_FILE_TREE_APPLIED__, false);
		assert.ok(warnings.some((w) => w.includes("view registration failed")));
		// A real registration: one entry, after the trajectory's order 10.
		const registrations = [];
		const disposers = [];
		const ctx = {
			effect: (fn) => { const dispose = fn(); if (typeof dispose === "function") disposers.push(dispose); return dispose; },
			slots: {
				inject: (name, gen) => { assert.equal(name, "conversation.view"); for (const r of gen()) registrations.push(r); },
				register: (opts, Component) => ({ opts, Component }),
			},
		};
		mod.apply(ctx);
		assert.equal(registrations.length, 1);
		assert.equal(registrations[0].opts.name, "conversation.view");
		assert.equal(registrations[0].opts.id, "file-tree");
		assert.equal(registrations[0].opts.order, 20);
		assert.equal(typeof registrations[0].opts.label, "function");
		assert.equal(registrations[0].opts.label(), "文件树");
		assert.equal(registrations[0].Component, mod.FileTreeView);
		assert.equal(globalThis.__DSH_FILE_TREE_APPLIED__, true);
		// Double apply (two Host rows materializing the same bundle) registers nothing twice.
		mod.apply(ctx);
		assert.equal(registrations.length, 1);
		// Unload releases the guard so enable/disable works.
		for (const dispose of disposers) dispose();
		assert.equal(globalThis.__DSH_FILE_TREE_APPLIED__, false);
	} finally {
		console.warn = originalWarn;
		globalThis.__DSH_FILE_TREE_APPLIED__ = false;
	}
});

/**
 * Host-half tests: the bounded walk (gitignore subset, caps, symlinks,
 * unreadable directories), the action layer (NO_PROJECT / PROJECT_UNREADABLE /
 * cache / refresh) and the HTTP envelope (405 / 415 / 403 / 200 / 409), plus
 * the "never break the Host" guarantee of apply().
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";

import { BUILD, ROUTE, TreeError, apply, createHandler, createTreeService, decodeInput, sameOrigin } from "../index.js";
import { DEFAULT_EXCLUDE, VERSION, createIgnore, normalizeConfig, parseGitignore, walkTree } from "../lib/walk.js";

const here = path.dirname(fileURLToPath(import.meta.url));

/** A throwaway project directory with the shape a real one has. */
function makeProject() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-file-tree-"));
	const write = (rel, text = "") => {
		const abs = path.join(dir, rel);
		fs.mkdirSync(path.dirname(abs), { recursive: true });
		fs.writeFileSync(abs, text);
	};
	write("package.json", "{}");
	write("README.md", "hello");
	write("lib/a.js", "x".repeat(10));
	write("lib/b.js", "y".repeat(20));
	write("lib/deep/c.js", "z".repeat(5));
	write("node_modules/dep/index.js", "ignored by exclude");
	write("dist/bundle.js", "ignored by exclude");
	write(".hidden/file", "hidden");
	write(".env", "SECRET=1");
	write("build/out.js", "ignored by gitignore dir");
	write("docs/build/keep.txt", "ignored as well: build/ is unanchored");
	write("logs/app.log", "ignored by gitignore *.log");
	write("assets/keep.png", "png");
	write("assets/skip.tmp", "tmp");
	fs.writeFileSync(path.join(dir, ".gitignore"), "# comment\nbuild/\n*.log\n!keep.log\n/assets/*.tmp\n");
	return dir;
}

function fakeIo(overrides = {}) {
	return { readdir: fs.promises.readdir, stat: fs.promises.stat, lstat: fs.promises.lstat, readFile: fs.promises.readFile, ...overrides };
}

test("normalizeConfig clamps every knob and keeps the default excludes when the config is unusable", () => {
	const cfg = normalizeConfig({ maxEntries: 10, maxDepth: 999, cacheSeconds: -5, exclude: ["ok", "with/slash", 42, ""] });
	assert.equal(cfg.maxEntries, 100);
	assert.equal(cfg.maxDepth, 64);
	assert.equal(cfg.cacheSeconds, 0);
	assert.deepEqual(cfg.exclude, ["ok"]);
	assert.equal(cfg.respectGitignore, true);
	assert.deepEqual(normalizeConfig(null).exclude, [...DEFAULT_EXCLUDE]);
	assert.equal(normalizeConfig("junk").maxEntries, 20000);
});

test("gitignore subset: names, directories, anchoring, globs and negation by last match", () => {
	const patterns = parseGitignore("# c\n\n*.log\nbuild/\n/docs/*.tmp\n!keep.log\n\\#literal\n/node_modules\n**/cache\n");
	assert.deepEqual(patterns.map((p) => [p.negative, p.dirOnly]), [[false, false], [false, true], [false, false], [true, false], [false, false], [false, false], [false, false]]);
	const ig = createIgnore();
	ig.addLayer("*.log\nbuild/\n/docs/*.tmp\n!keep.log\n/node_modules\n**/cache\n", "");
	assert.equal(ig.ignored("logs/app.log", false), true);
	assert.equal(ig.ignored("keep.log", false), false, "negation wins as the last match");
	assert.equal(ig.ignored("build", true), true);
	assert.equal(ig.ignored("build", false), false, "a directory pattern never matches a file");
	assert.equal(ig.ignored("docs/build", true), true, "an unanchored directory pattern matches at any depth, like git");
	assert.equal(ig.ignored("docs/a.tmp", false), true, "anchored pattern matches under docs");
	assert.equal(ig.ignored("src/docs/a.tmp", false), false, "anchored pattern is relative to its gitignore");
	assert.equal(ig.ignored("node_modules", true), true);
	assert.equal(ig.ignored("a/node_modules", true), false, "leading slash anchors to the root");
	assert.equal(ig.ignored("x/y/cache", true), true, "**/cache matches at any depth");
	assert.equal(ig.ignored("x/cachefile", false), false);
	// A nested layer applies only below its directory and wins over the parent.
	ig.addLayer("!app.log\n", "logs");
	assert.equal(ig.ignored("logs/app.log", false), false);
	assert.equal(ig.ignored("other/app.log", false), true);
	assert.equal(ig.ignored("build", true), true, "parent rules still apply below");
	assert.equal(ig.size(), 2);
});

test("walkTree sizes, counts, skips, hides and honours .gitignore", async () => {
	const dir = makeProject();
	try {
		const result = await walkTree(dir, normalizeConfig(null), fakeIo());
		assert.equal(result.root, dir);
		assert.equal(result.tree.type, "root");
		assert.equal(result.truncated, false);
		assert.equal(result.summary.gitignores, 1);
		const byName = Object.fromEntries(result.tree.children.map((c) => [c.name, c]));
		const names = result.tree.children.map((c) => c.name);
		assert.deepEqual([...names].sort(), [".env", ".gitignore", ".hidden", "README.md", "assets", "lib", "package.json"]);
		const firstFile = names.findIndex((n) => byName[n].type !== "dir");
		assert.ok(firstFile > 0 && names.slice(0, firstFile).every((n) => byName[n].type === "dir") && names.slice(firstFile).every((n) => byName[n].type !== "dir"), "directories sort before files");
		assert.ok(names.indexOf("assets") < names.indexOf("lib"));
		// Excluded names and ignored entries never appear at any depth.
		assert.equal(byName.node_modules, undefined);
		assert.equal(byName.dist, undefined);
		assert.equal(byName.build, undefined, "build/ ignored by the root .gitignore");
		assert.equal(byName.logs, undefined, "logs holds only an ignored *.log");
		assert.equal(byName.docs, undefined, "docs holds only the ignored docs/build, so it is pruned");
		assert.equal(byName.assets.children.some((c) => c.name === "skip.tmp"), false, "/assets/*.tmp is anchored");
		// Aggregates.
		assert.equal(byName.lib.size, 35);
		assert.equal(byName.lib.files, 3);
		assert.equal(byName.lib.dirs, 1);
		assert.equal(byName.lib.children.find((c) => c.name === "deep").files, 1);
		const expected = [".gitignore", ".env", ".hidden/file", "assets/keep.png", "lib/a.js", "lib/b.js", "lib/deep/c.js", "package.json", "README.md"];
		assert.equal(result.summary.files, expected.length, "exactly the files a git status would list, hidden ones included");
		assert.equal(result.summary.bytes, expected.reduce((sum, rel) => sum + fs.statSync(path.join(dir, rel)).size, 0));
		assert.equal(result.tree.files, result.summary.files);
		// Hidden flag and directories before files.
		assert.equal(byName[".env"].hidden, true);
		assert.equal(byName[".gitignore"].hidden, true);
		assert.equal(result.tree.children.slice(0, 3).every((c) => c.type === "dir"), true);
		assert.equal(Number.isFinite(result.elapsedMs), true);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("walkTree: caps and symlink loops", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-file-tree-cap-"));
	try {
		for (let i = 0; i < 6; i += 1) fs.writeFileSync(path.join(dir, "f" + i + ".txt"), "ab");
		fs.mkdirSync(path.join(dir, "a/b/c"), { recursive: true });
		fs.writeFileSync(path.join(dir, "a/b/c/leaf.txt"), "x");
		// A symlinked directory must be listed as a link, never followed.
		// Windows only grants symlinks to admins; a directory junction is the same
		// reparse-point kind to the walker (dirent.isSymbolicLink() === true) and
		// works for every user.
		fs.symlinkSync(dir, path.join(dir, "a/loop"), process.platform === "win32" ? "junction" : "dir");
		const depth = await walkTree(dir, normalizeConfig({ maxDepth: 2 }), fakeIo());
		const a = depth.tree.children.find((c) => c.name === "a");
		assert.equal(a.cut, undefined);
		const b = a.children.find((c) => c.name === "b");
		assert.equal(b.cut, "depth", "directories past maxDepth are marked, not entered");
		assert.equal(depth.tree.children.filter((c) => c.type === "dir").length, 1, "loop appears as a symlink, not a directory");
		const loop = a.children.find((c) => c.name === "loop");
		assert.equal(loop.type, "symlink");
		// The walk itself honours any cap; normalizeConfig only clamps what a config may ask for.
		const capped = await walkTree(dir, { ...normalizeConfig(null), maxEntries: 3 }, fakeIo());
		assert.equal(capped.truncated, true);
		assert.equal(typeof capped.truncatedAt, "string");
		assert.equal(capped.summary.entries, 3);
		const flag = capped.tree.children.find((c) => c.name === "a");
		assert.equal(flag.cut, "entries", "the directory where the cap hit says so");
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("walkTree: an unreadable directory becomes an error node instead of a failed scan", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-file-tree-err-"));
	try {
		const locked = path.join(dir, "locked");
		fs.mkdirSync(locked);
		// chmod does not deny reads on Windows (ACLs govern access there), so emulate
		// the EACCES the filesystem face reports; POSIX keeps using a real 000 directory.
		const io = process.platform === "win32"
			? fakeIo({
				readdir: async (target, ...args) => {
					if (path.resolve(target) === path.resolve(locked)) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
					return fs.promises.readdir(target, ...args);
				},
			})
			: fakeIo();
		if (process.platform !== "win32") fs.chmodSync(locked, 0o000);
		const result = await walkTree(dir, normalizeConfig(null), io);
		if (process.getuid?.() === 0) {
			// Root reads everything; the branch below cannot be exercised here.
			assert.ok(Array.isArray(result.tree.children));
		} else {
			const locked = result.tree.children.find((c) => c.name === "locked");
			assert.equal(locked.error, "EACCES");
			assert.equal(result.summary.errors, 1);
			assert.equal(result.truncated, false);
		}
	} finally {
		if (process.platform !== "win32") fs.chmodSync(path.join(dir, "locked"), 0o755);
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("decodeInput validates the request shape", () => {
	assert.deepEqual(decodeInput({ action: "inspect" }), { action: "inspect" });
	assert.deepEqual(decodeInput({ action: "tree", sessionId: "s1", refresh: true }), { action: "tree", sessionId: "s1", refresh: true });
	assert.deepEqual(decodeInput({ action: "tree", sessionId: "s1", refresh: "yes" }).refresh, false);
	assert.throws(() => decodeInput(null), (e) => e instanceof TreeError && e.code === "INVALID_REQUEST");
	assert.throws(() => decodeInput([]), TreeError);
	assert.throws(() => decodeInput({ action: "rm" }), TreeError);
	assert.throws(() => decodeInput({ action: "tree" }), TreeError);
	assert.throws(() => decodeInput({ action: "tree", sessionId: 7 }), TreeError);
	assert.throws(() => decodeInput({ action: "tree", sessionId: "" }), TreeError);
});

test("action layer: NO_PROJECT, PROJECT_UNREADABLE, cache, refresh and inspect", async () => {
	const dir = makeProject();
	let scans = 0;
	const counting = { readdir: async (...args) => { scans += 1; return fs.promises.readdir(...args); } };
	const io = fakeIo(counting);
	const dirs = { s1: dir, sMissing: path.join(dir, "nope"), sFile: path.join(dir, "README.md") };
	const service = createTreeService(normalizeConfig({ cacheSeconds: 60 }), (id) => dirs[id] ?? null, io);
	try {
		await assert.rejects(service.handleAction({ action: "tree", sessionId: "none" }), (e) => e.code === "NO_PROJECT" && e.status === 409);
		await assert.rejects(service.handleAction({ action: "tree", sessionId: "sMissing" }), (e) => e.code === "PROJECT_UNREADABLE");
		await assert.rejects(service.handleAction({ action: "tree", sessionId: "sFile" }), (e) => e.code === "PROJECT_UNREADABLE");
		const first = await service.handleAction({ action: "tree", sessionId: "s1" });
		assert.equal(first.root, dir);
		assert.equal(first.build, BUILD);
		assert.equal(first.showHidden, false);
		const scansAfterFirst = scans;
		assert.ok(scansAfterFirst > 0);
		const second = await service.handleAction({ action: "tree", sessionId: "s1" });
		assert.equal(scans, scansAfterFirst, "a cached scan reads nothing");
		assert.equal(second.tree, first.tree, "the same object is served from cache");
		await service.handleAction({ action: "tree", sessionId: "s1", refresh: true });
		assert.ok(scans > scansAfterFirst, "refresh rescans");
		const info = await service.handleAction({ action: "inspect" });
		assert.equal(info.version, "1.0.1");
		assert.equal(info.config.maxEntries, 20000);
		assert.equal(info.cached, 1);
		await assert.rejects(service.handleAction({ action: "other" }), (e) => e.code === "INVALID_REQUEST");
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

/* ---------------------------- HTTP layer ---------------------------- */

function fakeRequest({ method = "POST", headers = {}, body } = {}) {
	const req = new EventEmitter();
	req.method = method;
	req.headers = headers;
	queueMicrotask(() => {
		if (body !== undefined) req.emit("data", body);
		req.emit("end");
	});
	return req;
}
function fakeResponse() {
	return {
		status: 0, headers: {}, payload: null,
		writeHead(status, headers) { this.status = status; this.headers = headers; },
		end(text) { this.payload = text === undefined ? null : JSON.parse(text); },
	};
}
const JSON_H = { "content-type": "application/json" };

test("HTTP layer: 405 / 415 / 403 / 200 / error envelopes", async () => {
	const dir = makeProject();
	const service = createTreeService(normalizeConfig(null), (id) => (id === "s1" ? dir : null), fakeIo());
	const handler = createHandler(service);
	try {
		const notAllowed = fakeResponse();
		await handler(fakeRequest({ method: "GET" }), notAllowed);
		assert.equal(notAllowed.status, 405);
		assert.equal(notAllowed.headers.allow, "POST");
		const wrongType = fakeResponse();
		await handler(fakeRequest({ headers: { "content-type": "text/plain" } }), wrongType);
		assert.equal(wrongType.status, 415);
		assert.equal(wrongType.payload.error.code, "INVALID_REQUEST");
		const crossOrigin = fakeResponse();
		await handler(fakeRequest({ headers: { ...JSON_H, origin: "https://evil.example", host: "127.0.0.1:52777" } }), crossOrigin);
		assert.equal(crossOrigin.status, 403);
		assert.equal(crossOrigin.payload.error.code, "FORBIDDEN");
		assert.equal(sameOrigin({ headers: { origin: "http://h", host: "h" } }), true);
		assert.equal(sameOrigin({ headers: { origin: "https://h", host: "h" } }), true);
		assert.equal(sameOrigin({ headers: { host: "h" } }), true, "no Origin header (same-origin fetch) is allowed");
		assert.equal(sameOrigin({ headers: { origin: "null", host: "h" } }), true, "sandboxed pages send Origin: null");
		const ok = fakeResponse();
		await handler(fakeRequest({ headers: JSON_H, body: JSON.stringify({ action: "tree", sessionId: "s1" }) }), ok);
		assert.equal(ok.status, 200);
		assert.equal(ok.payload.ok, true);
		assert.equal(ok.payload.value.root, dir);
		const noProject = fakeResponse();
		await handler(fakeRequest({ headers: JSON_H, body: JSON.stringify({ action: "tree", sessionId: "nope" }) }), noProject);
		assert.equal(noProject.status, 409);
		assert.deepEqual(noProject.payload, { ok: false, error: { code: "NO_PROJECT", message: "当前会话没有项目目录" } });
		const badJson = fakeResponse();
		await handler(fakeRequest({ headers: JSON_H, body: "{not json" }), badJson);
		assert.equal(badJson.status, 400);
		assert.equal(badJson.payload.error.code, "INVALID_REQUEST");
		const badAction = fakeResponse();
		await handler(fakeRequest({ headers: JSON_H, body: JSON.stringify({ action: "tree" }) }), badAction);
		assert.equal(badAction.status, 400);
		const oversized = fakeResponse();
		await handler(fakeRequest({ headers: JSON_H, body: "x".repeat(17 * 1024) }), oversized);
		assert.equal(oversized.status, 413);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

/* ------------------------- never break the Host ------------------------- */

test("apply never throws: no webServer, throwing services, and a normal registration", () => {
	const warnings = [];
	const originalWarn = console.warn;
	console.warn = (...args) => warnings.push(args.join(" "));
	try {
		apply({}, undefined);
		assert.ok(warnings.some((w) => w.includes("webServer unavailable")));
		apply({ sessions: null }, { maxEntries: "junk" });
		apply({ sessions: { get() { throw new Error("boom"); }, list() { throw new Error("boom"); } } }, {});
		const registered = [];
		const effects = [];
		apply({ effect: (fn) => { effects.push(fn); return fn(); }, inject: (needs, fn) => { assert.deepEqual(needs, ["webServer"]); fn({ effect: (f) => f(), webServer: { register: (route) => registered.push(route) } }); } }, {});
		assert.equal(registered.length, 1);
		assert.equal(registered[0].path, ROUTE);
		assert.equal(registered[0].kind, "exact");
		assert.equal(typeof registered[0].handler, "function");
		// The apply guard is released by the registration's disposer; emulate the unload.
		globalThis.__DSH_FILE_TREE_APPLIED__ = false;
		// A webServer whose register throws must not escape apply either.
		apply({ effect: (fn) => fn(), inject: (_needs, fn) => fn({ effect: (f) => f(), webServer: { register() { throw new Error("late"); } } }) }, {});
		assert.ok(warnings.some((w) => w.includes("route registration failed")));
		assert.equal(globalThis.__DSH_FILE_TREE_APPLIED__, false, "a failed registration leaves the guard down so a later apply can retry");
		// Only ctx.get (minimal test contexts).
		const viaGet = [];
		apply({ effect: (fn) => fn(), get: (name) => (name === "webServer" ? { register: (route) => viaGet.push(route) } : undefined) }, {});
		assert.equal(viaGet.length, 1);
	} finally {
		console.warn = originalWarn;
	}
});

test("build stamps and route are in lockstep with the Client half", () => {
	const client = fs.readFileSync(path.join(here, "..", "client.js"), "utf8");
	assert.equal(client.match(/const BUILD = "([^"]+)"/)[1], BUILD, "client.js BUILD differs from index.js BUILD");
	assert.equal(client.match(/const ROUTE = "([^"]+)"/)[1], ROUTE);
});

test("manifest declares the adapted DSH range and the reported version follows package.json", () => {
	const pkg = JSON.parse(fs.readFileSync(path.join(here, "..", "package.json"), "utf8"));
	// DSH 0.4.0-alpha.1 skips a bundle whose engines.dsh rejects the running version;
	// the lower bound keeps the prerelease suffix so 0.4.0-alpha.1 itself matches.
	assert.equal(pkg.engines.dsh, ">=0.4.0-alpha.1 <0.5.0");
	assert.equal(VERSION, pkg.version, "lib/walk.js VERSION (reported by inspect) differs from package.json");
});

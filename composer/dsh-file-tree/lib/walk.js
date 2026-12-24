/**
 * dsh-file-tree — bounded directory walk (Host half).
 *
 * One scan of the Session's project directory produces a single JSON tree the
 * Client draws twice: as a collapsible tree with size bars and as a treemap.
 * The walk is bounded (entry cap, depth cap), never follows symlinks, skips the
 * configured exclude names, and honours the `.gitignore` files it meets with a
 * practical subset of Git's rules (names, anchored paths, `*`/`?`/`**`, `!`
 * negation by last match).
 *
 * Every node is plain JSON:
 *   { name, type: 'dir' | 'file', size, files, dirs, mtime, hidden, cut?, children? }
 * `size` of a directory is the summed size of the files below it; `files` /
 * `dirs` count the descendants; `cut` marks a directory the walk did not enter
 * (depth or entry cap reached) so the view can say so.
 */
import fs from "node:fs";
import path from "node:path";

/** Package version reported by `inspect`. */
export const VERSION = "1.0.1";

/** Names skipped wherever they appear unless the config replaces the list. */
export const DEFAULT_EXCLUDE = Object.freeze([
	"node_modules", ".git", "dist", "build", "out", ".next", ".nuxt", ".svelte-kit", ".turbo", ".cache",
	"coverage", "__pycache__", ".venv", "venv", "target", ".pnpm-store",
]);

/** Hard ceilings a config can never exceed (the route is reachable from the page). */
export const LIMITS = Object.freeze({ maxEntries: 200000, maxDepth: 64, cacheSeconds: 300 });

function intIn(value, fallback, min, max) {
	const n = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : fallback;
	return Math.min(max, Math.max(min, n));
}

/** Clamp the plugin config into the values the walk uses. */
export function normalizeConfig(config) {
	const raw = config !== null && typeof config === "object" && !Array.isArray(config) ? config : {};
	const exclude = Array.isArray(raw.exclude)
		? raw.exclude.filter((name) => typeof name === "string" && name !== "" && !name.includes("/"))
		: [...DEFAULT_EXCLUDE];
	return {
		maxEntries: intIn(raw.maxEntries, 20000, 100, LIMITS.maxEntries),
		maxDepth: intIn(raw.maxDepth, 24, 1, LIMITS.maxDepth),
		showHidden: raw.showHidden === true,
		respectGitignore: raw.respectGitignore !== false,
		exclude,
		cacheSeconds: intIn(raw.cacheSeconds, 5, 0, LIMITS.cacheSeconds),
	};
}

/* ------------------------------------------------------------------ */
/* .gitignore subset                                                   */
/* ------------------------------------------------------------------ */

/** Escape a literal for a RegExp source. */
function escapeRe(text) {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Translate one gitignore pattern body (without `!` and trailing `/`) into a
 * regular expression source matched against a `/`-joined relative path.
 */
function globToRe(body) {
	let out = "";
	let anchored = false;
	let i = 0;
	// Leading `**/` matches at any depth: drop it and stay unanchored.
	if (body.startsWith("**/")) body = body.slice(3);
	// A separator anywhere but at the end anchors the pattern to its directory.
	if (body.slice(0, -1).includes("/")) anchored = true;
	if (body.startsWith("/")) {
		anchored = true;
		body = body.slice(1);
	}
	while (i < body.length) {
		if (body.startsWith("**/", i)) {
			out += "(?:[^/]+/)*";
			i += 3;
			continue;
		}
		if (body.startsWith("/**", i) && i + 3 === body.length) {
			out += "/.*";
			i += 3;
			continue;
		}
		if (body.startsWith("**", i)) {
			out += ".*";
			i += 2;
			continue;
		}
		const ch = body[i];
		if (ch === "*") {
			out += "[^/]*";
			i += 1;
			continue;
		}
		if (ch === "?") {
			out += "[^/]";
			i += 1;
			continue;
		}
		if (ch === "\\" && i + 1 < body.length && ("*?#!\\".includes(body[i + 1]) || body[i + 1] === " ")) {
			out += escapeRe(body[i + 1]);
			i += 2;
			continue;
		}
		out += escapeRe(ch);
		i += 1;
	}
	const prefix = anchored ? "^" : "(?:^.*/)?";
	return prefix + out + (anchored ? "(?:/.*)?$" : "$");
}

/**
 * Parse one `.gitignore` text into ordered patterns.
 * @param text - file text.
 * @returns patterns in file order, each with its compiled matcher.
 */
export function parseGitignore(text) {
	const patterns = [];
	if (typeof text !== "string") return patterns;
	for (const rawLine of text.split(/\r?\n/)) {
		let line = rawLine;
		if (line === "" || line.startsWith("#")) continue;
		// Trailing spaces are ignored unless escaped with a backslash.
		line = line.replace(/(?<!\\)\s+$/, "");
		if (line === "") continue;
		let negative = false;
		if (line.startsWith("!")) {
			negative = true;
			line = line.slice(1);
		} else if (line.startsWith("\\!")) {
			line = line.slice(1);
		}
		let dirOnly = false;
		if (line.endsWith("/")) {
			dirOnly = true;
			line = line.slice(0, -1);
		}
		if (line === "") continue;
		let regex;
		try {
			regex = new RegExp(globToRe(line));
		} catch {
			continue;
		}
		patterns.push({ negative, dirOnly, regex });
	}
	return patterns;
}

/**
 * An ordered stack of .gitignore layers, deepest last; a path is ignored when
 * the last matching pattern over all applicable layers is a positive one.
 */
export function createIgnore() {
	const layers = [];
	/** @param text - the .gitignore text. @param base - `/`-joined directory it lives in, "" for the root. */
	const addLayer = (text, base) => {
		const patterns = parseGitignore(text);
		if (patterns.length > 0) layers.push({ base, patterns });
	};
	/** @param rel - `/`-joined path relative to the scan root. @param isDir - whether the entry is a directory. */
	const ignored = (rel, isDir) => {
		let verdict = false;
		for (const layer of layers) {
			if (layer.base !== "" && !(rel === layer.base || rel.startsWith(layer.base + "/"))) continue;
			const local = layer.base === "" ? rel : rel.slice(layer.base.length + 1);
			for (const pattern of layer.patterns) {
				if (pattern.dirOnly && !isDir) {
					// A directory pattern matches nothing for a file; a file named like
					// the pattern is a different entry.
					continue;
				}
				if (pattern.regex.test(local)) verdict = !pattern.negative;
			}
		}
		return verdict;
	};
	return { addLayer, ignored, size: () => layers.length };
}

/* ------------------------------------------------------------------ */
/* walk                                                                */
/* ------------------------------------------------------------------ */

const toPosix = (p) => (path.sep === "\\" ? p.split(path.sep).join("/") : p);
const isHidden = (name) => name.startsWith(".");

/** Compare names like a file browser: case-insensitive, digits in natural order, directories first. */
export function compareNames(a, b) {
	if (a.type !== b.type) return a.type === "dir" ? -1 : 1;
	const x = a.name.toLowerCase();
	const y = b.name.toLowerCase();
	if (x === y) return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
	return x.localeCompare(y, "en", { numeric: true, sensitivity: "base" });
}

/**
 * Scan `root` into one tree.
 * @param root - absolute directory to scan.
 * @param options - normalized config (`maxEntries`, `maxDepth`, `respectGitignore`, `exclude`).
 * @param io - filesystem face (`readdir`, `stat`, `lstat`, `readFile`); tests inject a fake.
 * @returns the scan result; never rejects for per-entry failures (they become `error` nodes).
 */
export async function walkTree(root, options, io = fs.promises) {
	const started = Date.now();
	const exclude = new Set(options.exclude ?? DEFAULT_EXCLUDE);
	const ignore = createIgnore();
	const state = { entries: 0, files: 0, dirs: 0, bytes: 0, truncated: false, truncatedAt: null, gitignores: 0, errors: 0 };
	const cap = options.maxEntries ?? 20000;
	const maxDepth = options.maxDepth ?? 24;

	const readGitignore = async (absDir, relDir) => {
		if (options.respectGitignore === false) return;
		try {
			const text = await io.readFile(path.join(absDir, ".gitignore"), "utf8");
			if (typeof text === "string" && text.length < 1_000_000) {
				ignore.addLayer(text, relDir);
				state.gitignores += 1;
			}
		} catch {
			// No .gitignore here (or unreadable): nothing to add.
		}
	};

	const scanDir = async (absDir, relDir, name, depth) => {
		const node = { name, type: "dir", size: 0, files: 0, dirs: 0, mtime: null, hidden: isHidden(name), children: [] };
		if (depth >= maxDepth) {
			node.cut = "depth";
			return node;
		}
		let listing;
		try {
			listing = await io.readdir(absDir, { withFileTypes: true });
		} catch (error) {
			node.error = error?.code ?? "EIO";
			state.errors += 1;
			return node;
		}
		await readGitignore(absDir, relDir);
		const entries = [];
		for (const dirent of listing) {
			const childName = dirent.name;
			if (exclude.has(childName)) continue;
			const rel = relDir === "" ? childName : relDir + "/" + childName;
			let kind = "file";
			try {
				// isDirectory / isSymbolicLink can throw on exotic filesystems.
				if (dirent.isDirectory()) kind = "dir";
				else if (dirent.isSymbolicLink()) kind = "symlink";
				else if (!dirent.isFile()) continue;
			} catch {
				continue;
			}
			if (ignore.ignored(rel, kind === "dir")) continue;
			entries.push({ dirent, name: childName, rel, kind, hidden: isHidden(childName) });
		}
		entries.sort((a, b) => compareNames(
			{ name: a.name, type: a.kind === "dir" ? "dir" : "file" },
			{ name: b.name, type: b.kind === "dir" ? "dir" : "file" },
		));
		// Every child was excluded or ignored: the folder carries nothing for the
		// reader (git would not track it either), so it is left out of the tree.
		if (entries.length === 0 && listing.length > 0) return null;
		const statBatch = 64;
		for (let i = 0; i < entries.length; i += statBatch) {
			if (state.truncated) break;
			const batch = entries.slice(i, i + statBatch);
			const stats = await Promise.all(batch.map((entry) => (
				entry.kind === "dir" ? Promise.resolve(null) : io.lstat(path.join(absDir, entry.name)).catch(() => null)
			)));
			for (let j = 0; j < batch.length; j += 1) {
				const entry = batch[j];
				if (state.entries >= cap) {
					if (!state.truncated) {
						state.truncated = true;
						state.truncatedAt = relDir || "/";
					}
					break;
				}
				state.entries += 1;
				if (entry.kind === "dir") {
					const child = await scanDir(path.join(absDir, entry.name), entry.rel, entry.name, depth + 1);
					if (child === null) continue;
					state.dirs += 1;
					node.children.push(child);
					node.size += child.size;
					node.dirs += 1 + child.dirs;
				} else {
					state.files += 1;
					const st = stats[j];
					const size = st !== null && Number.isFinite(st.size) ? st.size : 0;
					state.bytes += size;
					node.size += size;
					node.children.push({
						name: entry.name,
						type: entry.kind === "symlink" ? "symlink" : "file",
						size,
						files: 1,
						dirs: 0,
						mtime: st !== null && Number.isFinite(st.mtimeMs) ? Math.floor(st.mtimeMs) : null,
						hidden: entry.hidden,
					});
				}
			}
		}
		if (state.truncated && node.children.length < entries.length && !node.cut) node.cut = "entries";
		// Give the Host's event loop a breath between directories.
		await new Promise((resolve) => setImmediate(resolve));
		return node;
	};

	const rootName = path.basename(root) || root;
	const tree = await scanDir(root, "", rootName, 0);
	// Per-directory file counts are the sum of the files below it.
	const countFiles = (node) => {
		if (node.type !== "dir") return 1;
		let total = 0;
		for (const child of node.children ?? []) total += countFiles(child);
		node.files = total;
		return total;
	};
	countFiles(tree);
	tree.name = rootName;
	tree.type = "root";
	return {
		root,
		name: rootName,
		tree,
		summary: {
			entries: state.entries,
			files: state.files,
			dirs: state.dirs,
			bytes: state.bytes,
			gitignores: state.gitignores,
			errors: state.errors,
		},
		truncated: state.truncated,
		truncatedAt: state.truncatedAt,
		elapsedMs: Date.now() - started,
	};
}

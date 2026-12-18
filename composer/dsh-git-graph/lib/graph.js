/**
 * dsh-git-graph — pure helpers for the commit graph (Host half).
 *
 * `git log` is read newest first with every commit's parents, and the lane
 * assigner below turns that list into the geometry a gitk-style graph draws:
 * every commit sits on one lane, its first parent continues on that lane,
 * extra parents (merges) fan out to other lanes, and lanes whose commit has
 * arrived fold back into the node. Everything here is plain data so it can be
 * unit-tested without git.
 */

/** Field / record separators the `--format` on the Host uses (never in a subject). */
export const FIELD = "\x1f";
export const RECORD = "\x1e";

/**
 * Parse `git log --format` output: fields separated by U+001F, records by U+001E.
 * Order: hash, parents, author name, author email, author time, commit time,
 * subject, refs. A subject that happens to contain a field separator is
 * re-joined, so no record is ever lost.
 * @param text - raw git output.
 * @returns commits newest first.
 */
export function parseLog(text) {
	const commits = [];
	if (typeof text !== "string" || text === "") return commits;
	for (const chunk of text.split(RECORD)) {
		// git terminates every record with a newline, so each chunk after the
		// first starts with "\n"; strip the padding before validating the hash.
		const raw = chunk.replace(/^\n+/, "").replace(/\n+$/, "");
		if (raw === "") continue;
		const f = raw.split(FIELD);
		if (f.length < 8 || !/^[0-9a-f]{40}$/.test(f[0])) continue;
		const refs = f[f.length - 1].split(",").map((r) => r.trim()).filter(Boolean);
		commits.push({
			hash: f[0],
			parents: f[1] === "" ? [] : f[1].split(" ").filter((p) => /^[0-9a-f]{40}$/.test(p)),
			author: f[2] ?? "",
			email: f[3] ?? "",
			time: Number(f[4]) || 0,
			commitTime: Number(f[5]) || 0,
			subject: f.slice(6, f.length - 1).join(FIELD),
			refs,
		});
	}
	return commits;
}

/**
 * Parse `git diff-tree --numstat` output: `added<TAB>deleted<TAB>path`.
 * Binary files carry `-` for both counts; renames keep git's `a => b` spelling.
 * @param text - raw git output.
 * @returns files with numeric counts (`null` for binary) and the totals.
 */
export function parseNumstat(text) {
	const files = [];
	if (typeof text !== "string" || text === "") return { files, added: 0, deleted: 0 };
	for (const line of text.split("\n")) {
		if (line === "") continue;
		const parts = line.split("\t");
		if (parts.length < 3) continue;
		const [a, d, ...rest] = parts;
		const binary = a === "-" || d === "-";
		const added = binary ? 0 : Number(a) || 0;
		const deleted = binary ? 0 : Number(d) || 0;
		files.push({ path: rest.join("\t"), added: binary ? null : added, deleted: binary ? null : deleted, binary });
	}
	return {
		files,
		added: files.reduce((sum, f) => sum + (f.added ?? 0), 0),
		deleted: files.reduce((sum, f) => sum + (f.deleted ?? 0), 0),
	};
}

/**
 * Parse `git status --porcelain=v1 -b`.
 * @param text - raw git output.
 * @returns branch line plus counts by kind.
 */
export function parseStatus(text) {
	const out = { branch: null, upstream: null, ahead: 0, behind: 0, detached: false, modified: 0, added: 0, deleted: 0, renamed: 0, untracked: 0, conflicted: 0, total: 0 };
	if (typeof text !== "string") return out;
	for (const line of text.split("\n")) {
		if (line === "") continue;
		if (line.startsWith("## ")) {
			if (out.branch !== null) continue; // only the first header describes HEAD
			const head = line.slice(3);
			const arrow = head.indexOf("...");
			let name = arrow >= 0 ? head.slice(0, arrow) : head;
			if (name.startsWith("HEAD (no branch)") || name.startsWith("No branch")) {
				out.detached = true;
				name = "HEAD";
			}
			out.branch = name;
			if (arrow >= 0) {
				const rest = head.slice(arrow + 3);
				const bracket = rest.indexOf(" [");
				out.upstream = bracket >= 0 ? rest.slice(0, bracket) : rest;
				const track = bracket >= 0 ? rest.slice(bracket) : "";
				const ahead = track.match(/ahead (\d+)/);
				const behind = track.match(/behind (\d+)/);
				out.ahead = ahead ? Number(ahead[1]) : 0;
				out.behind = behind ? Number(behind[1]) : 0;
			}
			continue;
		}
		if (line.length < 2) continue;
		const x = line[0];
		const y = line[1];
		out.total += 1;
		if (x === "?" && y === "?") out.untracked += 1;
		else if (x === "U" || y === "U" || x === "A" && y === "A" || x === "D" && y === "D") out.conflicted += 1;
		else if (x === "R" || y === "R" || x === "C" || y === "C") out.renamed += 1;
		else if (x === "A" || y === "A") out.added += 1;
		else if (x === "D" || y === "D") out.deleted += 1;
		else out.modified += 1;
	}
	return out;
}

/**
 * Parse `git for-each-ref --format=<refname>%1f<objectname:short>%1f<HEAD>%1f<upstream:short>%1f<track>`
 * over `refs/heads` and `refs/remotes`. Full names are shortened here so a
 * symbolic `refs/remotes/origin/HEAD` (whose `:short` spelling is just "origin",
 * indistinguishable from a local branch) can be dropped instead of shown.
 * @param text - raw git output.
 * @returns refs with `head` marking the checked-out one.
 */
export function parseRefs(text) {
	const refs = [];
	if (typeof text !== "string") return refs;
	for (const line of text.split("\n")) {
		if (line === "") continue;
		const [full, short, head, upstream, track] = line.split(FIELD);
		if (typeof full !== "string" || full === "") continue;
		const name = full.replace(/^refs\/(heads|remotes)\//, "");
		if (name === "" || name.endsWith("/HEAD")) continue;
		refs.push({ name, short: short ?? full.slice(0, 7), head: head === "*", upstream: upstream && upstream !== "" ? upstream : null, track: track && track !== "" ? track : null });
	}
	return refs;
}

/**
 * Assign every commit (newest first) to a lane and describe the edges its row
 * draws. One lane slot holds the hash that lane is waiting for; a commit's
 * first parent continues on its own lane, extra parents take free lanes, and
 * lanes whose commit has arrived join the node.
 * @param commits - parsed commits, newest first.
 * @param options - `{ maxLanes }`: lanes never exceed this; a wider history
 *   shares lane 0 rather than growing without bound.
 * @returns `{ rows, lanes }`; each row: `{ lane, pass, inEdges, outEdges }`
 *   where `pass` are the lanes with a line arriving at the row's top,
 *   `inEdges` the lanes folding into the node, `outEdges` the `{ from, to }`
 *   lanes leaving it (`from === to` is a straight line).
 */
export function assignLanes(commits, options = {}) {
	const maxLanes = Math.max(1, Math.floor(options.maxLanes ?? 24));
	const active = [];
	const rows = [];
	let lanes = 0;
	const find = (hash) => {
		const out = [];
		for (let s = 0; s < active.length; s += 1) if (active[s] === hash) out.push(s);
		return out;
	};
	const freeSlot = () => {
		const i = active.indexOf(null);
		if (i >= 0) return i;
		if (active.length < maxLanes) {
			active.push(null);
			return active.length - 1;
		}
		return 0;
	};
	for (const commit of commits) {
		const pass = [];
		for (let s = 0; s < active.length; s += 1) if (active[s] !== null) pass.push(s);
		const hits = find(commit.hash);
		const lane = hits.length > 0 ? hits[0] : freeSlot();
		const inEdges = [];
		for (const s of hits) {
			if (s !== lane) {
				inEdges.push({ from: s, to: lane });
				active[s] = null;
			}
		}
		const outEdges = [];
		if (commit.parents.length === 0) {
			active[lane] = null;
		} else {
			// The first parent continues on this lane — unless another lane is
			// already awaiting it, in which case this lane joins that one and
			// ends here (gitk draws the same tightening).
			const first = find(commit.parents[0]).find((slot) => slot !== lane);
			if (first !== undefined) {
				outEdges.push({ from: lane, to: first });
				active[lane] = null;
			} else {
				active[lane] = commit.parents[0];
				outEdges.push({ from: lane, to: lane });
			}
			for (let k = 1; k < commit.parents.length; k += 1) {
				const parent = commit.parents[k];
				const existing = find(parent);
				const target = existing.length > 0 ? existing[0] : freeSlot();
				active[target] = parent;
				outEdges.push({ from: lane, to: target });
			}
		}
		rows.push({ lane, pass, inEdges, outEdges });
		lanes = Math.max(lanes, active.length, pass.length);
		while (active.length > 0 && active[active.length - 1] === null) active.pop();
	}
	return { rows, lanes };
}

/**
 * dsh-github-explorer — push-policy state file under DSH_HOME.
 *
 * One small JSON document holds the policy and the bounded decision log.
 * Writes are atomic (tmp + rename) and debounced; disposal flushes. A
 * malformed document never blocks the gate: the shipped policy applies and
 * the problem is reported through `loadWarning`.
 */
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_POLICY, PolicyError, POLICY_VERSION, normalizePolicy } from "./policy.js";

/** How long a mutation waits before hitting the disk. */
export const FLUSH_DELAY_MS = 1000;
/** Rename retries when the target is briefly locked (Windows antivirus, indexers). */
export const RENAME_RETRIES = 5;
export const RENAME_DELAY_MS = 40;
/** Decision log entries kept in memory and on disk. */
export const AUDIT_LIMIT = 100;

export function defaultState() {
	return { version: POLICY_VERSION, policy: normalizePolicy(DEFAULT_POLICY), audit: [] };
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

function renameOver(tmp, file, attempt, options) {
	const { retries, delayMs, rename } = options;
	rename(tmp, file, (error) => {
		if (!error) {
			options.done();
			return;
		}
		const transient = error.code === "EPERM" || error.code === "EACCES" || error.code === "EBUSY";
		if (transient && attempt < retries) {
			const timer = setTimeout(() => renameOver(tmp, file, attempt + 1, options), delayMs * (attempt + 1));
			timer.unref?.();
			return;
		}
		options.fail(error);
	});
}

/**
 * Write `text` to `file` through a sibling temp file and a rename.
 * @param options - `{ retries, delayMs, rename, fsImpl }`; tests inject `rename` and `fsImpl`.
 */
export function writeAtomic(file, text, { retries = RENAME_RETRIES, delayMs = RENAME_DELAY_MS, rename = fs.rename, fsImpl = fs } = {}) {
	return new Promise((resolve, reject) => {
		fsImpl.mkdir(path.dirname(file), { recursive: true }, (mkdirError) => {
			if (mkdirError) {
				reject(mkdirError);
				return;
			}
			const tmp = file + ".tmp-" + String(process.pid);
			fsImpl.writeFile(tmp, text, (writeError) => {
				if (writeError) {
					reject(writeError);
					return;
				}
				renameOver(tmp, file, 0, { retries, delayMs, rename, done: resolve, fail: reject });
			});
		});
	});
}

export class PolicyStore {
	/**
	 * @param file - absolute path of the JSON document.
	 * @param options.fsImpl - `node:fs` or a test double (readFileSync, writeFileSync, mkdirSync).
	 * @param options.now - the clock, in milliseconds.
	 * @param options.rename - `fs.rename` or a test double, used by the atomic flush.
	 */
	constructor(file, { fsImpl = fs, now = () => Date.now(), rename = fs.rename } = {}) {
		this.file = file;
		this.fsImpl = fsImpl;
		this.rename = rename;
		this.now = now;
		this.state = defaultState();
		this.loadWarning = null;
		this.timer = null;
		this.dirty = false;
		this.writing = Promise.resolve();
	}

	/** Synchronous read at activation; a missing or malformed file keeps the defaults. */
	load() {
		this.loadWarning = null;
		let parsed;
		try {
			parsed = JSON.parse(this.fsImpl.readFileSync(this.file, "utf8"));
		} catch (error) {
			if (error?.code !== "ENOENT") this.loadWarning = "state file not loaded: " + String(error?.message ?? error);
			return this.state;
		}
		if (!isObject(parsed)) {
			this.loadWarning = "state file is not an object";
			return this.state;
		}
		let policy;
		try {
			policy = normalizePolicy(parsed.policy);
		} catch (error) {
			policy = normalizePolicy(DEFAULT_POLICY);
			this.loadWarning = error instanceof PolicyError ? error.code + ": " + error.message : "policy not loaded: " + String(error?.message ?? error);
		}
		const audit = Array.isArray(parsed.audit) ? parsed.audit.filter((entry) => isObject(entry) && typeof entry.at === "number").slice(0, AUDIT_LIMIT) : [];
		this.state = { version: POLICY_VERSION, policy, audit };
		return this.state;
	}

	get() {
		return this.state;
	}

	/** Validate and replace the policy; the normalized document is what gets stored. */
	setPolicy(value) {
		const policy = normalizePolicy(value);
		this.state = { ...this.state, policy };
		this.markDirty();
		return policy;
	}

	/** Prepend one decision; the log stays bounded. */
	record(entry) {
		const audit = [{ at: this.now(), ...entry }, ...this.state.audit].slice(0, AUDIT_LIMIT);
		this.state = { ...this.state, audit };
		this.markDirty();
	}

	clearAudit() {
		if (this.state.audit.length === 0) return;
		this.state = { ...this.state, audit: [] };
		this.markDirty();
	}

	/** Schedule a flush; repeated mutations share one write. */
	markDirty() {
		this.dirty = true;
		if (this.timer !== null) return;
		this.timer = setTimeout(() => {
			this.timer = null;
			this.flush().catch(() => {});
		}, FLUSH_DELAY_MS);
		this.timer.unref?.();
	}

	/** Durably write the current state when dirty. */
	async flush() {
		if (!this.dirty) return this.writing;
		this.dirty = false;
		const snapshot = JSON.stringify(this.state);
		this.writing = this.writing
			.then(() => writeAtomic(this.file, snapshot, { fsImpl: this.fsImpl, rename: this.rename }))
			.catch((error) => {
				console.warn("[github-explorer] policy write failed: " + String(error?.message ?? error));
			});
		return this.writing;
	}

	/** Final synchronous write on unload. */
	dispose() {
		if (this.timer !== null) {
			clearTimeout(this.timer);
			this.timer = null;
		}
		if (!this.dirty) return;
		try {
			this.fsImpl.mkdirSync(path.dirname(this.file), { recursive: true });
			this.fsImpl.writeFileSync(this.file, JSON.stringify(this.state));
			this.dirty = false;
		} catch (error) {
			console.warn("[github-explorer] policy dispose write failed: " + String(error?.message ?? error));
		}
	}
}

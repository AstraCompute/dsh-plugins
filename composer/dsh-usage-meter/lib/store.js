/**
 * dsh-usage-meter — JSON state file under DSH_HOME.
 *
 * One small document holds the per-session watermarks and peaks, the
 * per-project accumulators, the all-time peak, and the last quota readings.
 * Writes are atomic (tmp + rename) and throttled; disposal flushes.
 */
import fs from "node:fs";
import path from "node:path";

/** How long a mutation waits before hitting the disk. */
const FLUSH_DELAY_MS = 2000;
/** Rename retries when the target is briefly locked (see writeAtomic). */
const RENAME_RETRIES = 5;
const RENAME_DELAY_MS = 40;

export function defaultState() {
	return {
		version: 1,
		sessions: {},
		projects: {},
		daily: {},
		dailySeq: {},
		allTime: { peak: null, updatedAt: null },
		quota: { fetchedAt: null, glm: null, deepseek: null, glmAt: null, deepseekAt: null, glmAddOns: null, glmAddOnsAt: null, glmActivity: null, glmConfigured: null, deepseekConfigured: null, glmSource: null, deepseekSource: null, glmRef: null, deepseekRef: null, errors: {} },
	};
}

function isObject(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Rename `tmp` over `file`, retrying a few times on the transient errors a
 * Windows host produces when another process (antivirus, search indexer, a
 * reader) holds the target without FILE_SHARE_DELETE: EPERM, EACCES, EBUSY.
 * POSIX never raises these for rename, so the first attempt always settles.
 */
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
 * @param options - `{ retries, delayMs, rename }`; tests inject `rename`.
 */
export function writeAtomic(file, text, { retries = RENAME_RETRIES, delayMs = RENAME_DELAY_MS, rename = fs.rename } = {}) {
	return new Promise((resolve, reject) => {
		fs.mkdir(path.dirname(file), { recursive: true }, (mkdirError) => {
			if (mkdirError) {
				reject(mkdirError);
				return;
			}
			const tmp = file + ".tmp-" + String(process.pid);
			fs.writeFile(tmp, text, (writeError) => {
				if (writeError) {
					reject(writeError);
					return;
				}
				renameOver(tmp, file, 0, { retries, delayMs, rename, done: resolve, fail: reject });
			});
		});
	});
}

export class StateStore {
	/**
	 * @param file - absolute path of the JSON document.
	 */
	constructor(file) {
		this.file = file;
		this.state = defaultState();
		this.timer = null;
		this.dirty = false;
		this.writing = Promise.resolve();
	}

	/** Synchronous read at activation; a missing or malformed file keeps defaults. */
	load() {
		try {
			const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
			if (!isObject(parsed)) return;
			const base = defaultState();
			this.state = {
				...base,
				...parsed,
				sessions: isObject(parsed.sessions) ? parsed.sessions : {},
				projects: isObject(parsed.projects) ? parsed.projects : {},
				allTime: { ...base.allTime, ...(isObject(parsed.allTime) ? parsed.allTime : {}) },
				quota: { ...base.quota, ...(isObject(parsed.quota) ? parsed.quota : {}) },
			};
		} catch (error) {
			if (error?.code !== "ENOENT") console.warn("[usage-meter] state file not loaded: " + String(error?.message ?? error));
		}
	}

	get() {
		return this.state;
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
			.then(() => writeAtomic(this.file, snapshot))
			.catch((error) => {
				console.warn("[usage-meter] state write failed: " + String(error?.message ?? error));
			});
		return this.writing;
	}

	/** Final synchronous write on unload. */
	dispose() {
		if (this.timer !== null) {
			clearTimeout(this.timer);
			this.timer = null;
		}
		try {
			fs.mkdirSync(path.dirname(this.file), { recursive: true });
			fs.writeFileSync(this.file, JSON.stringify(this.state));
			this.dirty = false;
		} catch (error) {
			console.warn("[usage-meter] state dispose write failed: " + String(error?.message ?? error));
		}
	}
}

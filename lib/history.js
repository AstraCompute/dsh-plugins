/**
 * dsh-usage-meter — project history backfill.
 *
 * Discovers stored session ids of one project by listing the session
 * persistence directory named after the cwd (directory NAMES only), then
 * reads every log through the official read-only opener
 * `ctx.sessionData.open(id, { mode: 'read' })`, so format generations and
 * compression stay the backend's business.
 *
 * Exactly-once: every session record carries `throughSeq`, an EXCLUSIVE
 * watermark — the number of leading log events already folded into its
 * project. Live counting and the scan both skip events below it and only
 * ever raise it.
 */
import fs from "node:fs";
import path from "node:path";
import { addBuckets, addDailyUsage, addProjectUsage, emptyBuckets, foldStep, isBetterPeak, normalizeCwd, qualifiesForPeak, toPeak } from "./fold.js";

/**
 * Scan the stored logs of one project into its accumulator.
 * @param options
 * @param options.sessionsRoot - persistence root (`$DSH_HOME/sessions`).
 * @param options.cwd - the project directory.
 * @param options.sessionData - `ctx.sessionData`.
 * @param options.state - the plugin state (mutated).
 * @param options.limits - `{ peakMinTokens, peakMinDecodeMs, maxSessions }`.
 * @param options.ensureProject - `(state, cwd) => project` accessor.
 * @param options.ensureSession - `(state, id, cwd) => record` accessor.
 */
export async function scanProjectHistory({ sessionsRoot, cwd, sessionData, state, limits = {}, ensureProject, ensureSession }) {
	const maxSessions = limits.maxSessions ?? 400;
	const directory = path.join(sessionsRoot, normalizeCwd(cwd));
	let names;
	try {
		names = fs
			.readdirSync(directory, { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => entry.name);
	} catch (error) {
		if (error?.code === "ENOENT") return { scanned: 0, skipped: 0, requests: 0, added: emptyBuckets(), note: "NO_HISTORY_DIR" };
		throw error;
	}
	const project = ensureProject(state, cwd);
	const result = { scanned: 0, skipped: 0, requests: 0, added: emptyBuckets(), note: null, found: names.length };
	// Sessions never scanned (or only ever counted live) go first, so repeated
	// scans below the cap keep making progress instead of re-reading the same head.
	const scannedBefore = (id) => {
		const record = state.sessions[id];
		return record !== undefined && record.throughSeq > 0 && record.requests > 0;
	};
	names.sort((left, right) => Number(scannedBefore(left)) - Number(scannedBefore(right)));
	for (const name of names.slice(0, maxSessions)) {
		const sessionId = name;
		const record = ensureSession(state, sessionId, cwd);
		const watermark = typeof record.throughSeq === "number" ? record.throughSeq : 0;
		let data;
		try {
			data = await sessionData.open(sessionId, { mode: "read" });
		} catch {
			result.skipped += 1;
			continue;
		}
		try {
			const events = await data.readEvents();
			let fold = null;
			let lastSeq = watermark - 1;
			for (const event of events) {
				if (typeof event?.seq !== "number" || event.seq < watermark) continue;
				lastSeq = Math.max(lastSeq, event.seq);
				if (event.type === "step/end") record.steps += 1;
				const folded = foldStep(fold, event);
				fold = folded.state;
				if (folded.usage) {
					addProjectUsage(project, folded.usage, event.time, sessionId);
					addBuckets(result.added, folded.usage);
					record.requests += 1;
					result.requests += 1;
				}
				if (folded.timed) {
					record.timedSteps = (record.timedSteps ?? 0) + 1;
					record.decodeMs += folded.timed.decodeMs;
					record.decodeTokens += folded.timed.outputTokens;
					if (qualifiesForPeak(folded.timed, limits)) {
						if (isBetterPeak(folded.timed, record.peak)) record.peak = toPeak(folded.timed, sessionId);
						if (isBetterPeak(folded.timed, state.allTime.peak)) state.allTime.peak = toPeak(folded.timed, sessionId);
					}
				}
			}
			// Exclusive watermark: everything below the snapshot's log length is folded.
			const logLength = typeof data.seq === "number" ? data.seq : (events.at(-1)?.seq ?? -1) + 1;
			record.throughSeq = Math.max(watermark, lastSeq + 1, logLength);
			if (record.createdAt === null && typeof data.header?.createdAt === "number") record.createdAt = data.header.createdAt;
			record.updatedAt = Date.now();
			result.scanned += 1;
		} finally {
			try {
				await data.close?.();
			} catch {
				// a failed close of read-only data leaves nothing behind
			}
		}
	}
	project.scannedAt = Date.now();
	if (names.length > maxSessions) result.note = "TRUNCATED";
	return result;
}

/**
 * Backfill the daily × model aggregate from every stored session, across
 * projects and providers (unlike scanProjectHistory, which folds one project
 * directory). `state.dailySeq[id]` is this aggregate's OWN exclusive
 * watermark, so live counting (which only accepts the next contiguous seq)
 * and this scan never double count an event.
 * @param options
 * @param options.sessionsRoot - persistence root (`$DSH_HOME/sessions`).
 * @param options.sessionData - `ctx.sessionData`.
 * @param options.state - the plugin state (mutated).
 * @param options.limits - `{ maxSessions }`.
 */
export async function scanAllHistoryDaily({ sessionsRoot, sessionData, state, limits = {} }) {
	const maxSessions = limits.maxSessions ?? 400;
	const daily = state.daily ?? (state.daily = {});
	const dailySeq = state.dailySeq ?? (state.dailySeq = {});
	let directories;
	try {
		directories = fs.readdirSync(sessionsRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
	} catch (error) {
		if (error?.code === "ENOENT") return { scanned: 0, skipped: 0, requests: 0, added: emptyBuckets(), note: "NO_HISTORY_DIR", found: 0 };
		throw error;
	}
	const ids = [];
	for (const directory of directories) {
		let names;
		try {
			names = fs.readdirSync(path.join(sessionsRoot, directory), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
		} catch {
			continue;
		}
		for (const id of names) ids.push(id);
	}
	const progressed = (id) => (dailySeq[id] ?? 0) > 0;
	ids.sort((left, right) => Number(progressed(left)) - Number(progressed(right)));
	const result = { scanned: 0, skipped: 0, requests: 0, added: emptyBuckets(), note: null, found: ids.length };
	for (const id of ids.slice(0, maxSessions)) {
		const watermark = typeof dailySeq[id] === "number" ? dailySeq[id] : 0;
		let data;
		try {
			data = await sessionData.open(id, { mode: "read" });
		} catch {
			result.skipped += 1;
			continue;
		}
		try {
			const events = await data.readEvents();
			let fold = null;
			let lastSeq = watermark - 1;
			for (const event of events) {
				if (typeof event?.seq !== "number" || event.seq < watermark) continue;
				lastSeq = Math.max(lastSeq, event.seq);
				const folded = foldStep(fold, event);
				fold = folded.state;
				if (folded.usage) {
					addDailyUsage(daily, folded.usage, event.time, folded.model ?? null, folded.provider ?? null);
					addBuckets(result.added, folded.usage);
					result.requests += 1;
				}
			}
			const logLength = typeof data.seq === "number" ? data.seq : (events.at(-1)?.seq ?? -1) + 1;
			dailySeq[id] = Math.max(watermark, lastSeq + 1, logLength);
			result.scanned += 1;
		} finally {
			try {
				await data.close?.();
			} catch {
				// a failed close of read-only data leaves nothing behind
			}
		}
	}
	if (ids.length > maxSessions) result.note = "TRUNCATED";
	state.dailyBackfillAt = Date.now();
	return result;
}

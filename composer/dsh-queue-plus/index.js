/**
 * dsh-queue-plus — Host half.
 *
 * The shipped QueueDock can only *edit* a queued prompt whose content is pure
 * text: `session.updateQueue` accepts a text-only replacement content array,
 * so a queued message that carries an image or a file renders its edit button
 * disabled. It also has no way to change the queue order.
 *
 * This plugin adds both capabilities without touching the shipped packages:
 *
 * - `edit`  — replace the text of one queued message while keeping every
 *              image/file block (and its relative position) intact.
 * - `move`  — move one queued `next-turn` message one slot up or down.
 *
 * Both operations mutate the Agent's durable Inbox through its public
 * structural `Inbox` interface (`replace`, `splice`), which records an
 * `agent/inbox/spliced` event exactly like the shipped queue actions. Nothing
 * here rewrites history: queue rows are pending input, not transcript.
 *
 * Wire: `POST /dsh-queue-plus` (exact webServer route, JSON, same-origin).
 * The route is registered by the running Host; the Client half calls it.
 */

import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";

/** Route the Client posts to. */
const ROUTE = "/dsh-queue-plus";
/** Host-side protocol version reported by `inspect` (activation smoke test). */
export const VERSION = "1.2.1";
/** Max images one edit request may append (batch limits are enforced by the attachment store). */
const MAX_ADDED_IMAGES = 100;
/** How long a removed queue row stays restorable by the one-level undo. */
const UNDO_TTL_MS = 60_000;
/** Last removed pending message per Session, for the one-level undo toast. */
const lastRemoved = new Map();
/** Key bound for one request body (image edits carry canonical base64 image bytes). */
const MAX_BODY_BYTES = 32 * 1024 * 1024;
/** Upper bound on one edited text body (characters, not bytes). */
const MAX_TEXT_CHARS = 100_000;
/** Actions the Client may request. */
const ACTIONS = new Set(["edit", "move", "remove", "undoRemove", "resume", "inspect"]);

class QueuePlusError extends Error {
	constructor(code, message) {
		super(message);
		this.name = "QueuePlusError";
		this.code = code;
	}
}

/** Whether prompt content carries non-whitespace text or an attachment. */
export function hasPromptContent(content) {
	if (!Array.isArray(content)) return false;
	return content.some((part) => part.type !== "text" || String(part.text ?? "").trim().length > 0);
}

/** Join the text blocks of one content array. */
export function textOfContent(content) {
	if (!Array.isArray(content)) return "";
	return content
		.filter((block) => block?.type === "text" && typeof block.text === "string")
		.map((block) => block.text)
		.join("");
}

/** Whether one content array carries an image or file block. */
export function hasAttachments(content) {
	return Array.isArray(content) && content.some((block) => block?.type !== "text");
}

/** Localized reasons for attachment-store refusals (stable codes from dsh-attachment). */
const ATTACHMENT_REFUSAL_MESSAGES = {
	TOO_MANY_IMAGES: "一张排队消息里的图片数量超过限制",
	IMAGES_TOO_LARGE: "图片总大小超过限制",
	UNSUPPORTED_IMAGE_TYPE: "不支持这个图片格式（支持 PNG/JPEG/WebP/GIF）",
	IMAGE_DIMENSION_TOO_LARGE: "图片边长超过限制",
	IMAGE_PIXELS_TOO_LARGE: "图片像素数超过限制",
	IMAGE_TOO_LARGE: "图片文件太大",
	INVALID_IMAGE_BASE64: "图片数据不完整，请重新选择",
};

/**
 * Build the edited content of one queued message with attachment editing.
 *
 * Kept attachments stay in their original relative positions; `text` replaces
 * the text blocks (or is appended when the message had none); newly admitted
 * images are appended after the kept blocks. Attachment ids the caller asks to
 * keep must still exist, otherwise the edit is rejected instead of silently
 * dropping an image.
 *
 * @param content - current message content blocks.
 * @param text - edited text.
 * @param keepIds - ids of attachments to keep; undefined keeps every attachment.
 * @param newImageBlocks - durable image blocks for newly added images.
 * @returns replacement content blocks.
 */
export function buildEditedContent(content, text, keepIds, newImageBlocks = []) {
	const blocks = Array.isArray(content) ? content : [];
	const attachmentIds = new Set(
		blocks
			.filter((block) => block?.type === "image" || block?.type === "file")
			.map((block) => block.attachment?.attachmentId)
			.filter((id) => typeof id === "string"),
	);
	const keep = keepIds === undefined ? new Set(attachmentIds) : new Set(keepIds);
	for (const id of keep) {
		if (!attachmentIds.has(id)) {
			throw new QueuePlusError("ATTACHMENT_CHANGED", "附件已变化，请重新打开编辑");
		}
	}
	const out = [];
	let wroteText = false;
	for (const block of blocks) {
		if (block?.type === "text") {
			if (!wroteText && text.trim() !== "") {
				out.push({ type: "text", text });
				wroteText = true;
			}
			continue;
		}
		if (block?.type === "image" || block?.type === "file") {
			const id = block.attachment?.attachmentId;
			if (typeof id === "string" && keep.has(id)) out.push(block);
			continue;
		}
		out.push(block);
	}
	if (!wroteText && text.trim() !== "") out.push({ type: "text", text });
	for (const block of newImageBlocks) out.push(block);
	return out;
}

/** Enforce the deployment image budget over the final content of one message. */
function assertImageBudget(ctx, content) {
	const limits = ctx.get?.("attachments")?.imageLimits;
	if (limits === undefined) return;
	const images = content.filter((block) => block?.type === "image" && block.attachment !== undefined);
	if (typeof limits.maxImagesPerMessage === "number" && images.length > limits.maxImagesPerMessage) {
		throw new QueuePlusError("TOO_MANY_IMAGES", "一张排队消息里的图片数量超过限制（最多 " + String(limits.maxImagesPerMessage) + " 张）");
	}
	if (typeof limits.maxMessageImageBytes === "number") {
		const bytes = images.reduce((sum, block) => sum + (Number.isFinite(block.attachment.bytes) ? block.attachment.bytes : 0), 0);
		if (bytes > limits.maxMessageImageBytes) {
			throw new QueuePlusError("IMAGES_TOO_LARGE", "图片总大小超过限制（" + String(Math.round(limits.maxMessageImageBytes / (1024 * 1024))) + " MB）");
		}
	}
}

/** Decode one canonical-base64 wire image into store input bytes. */
function decodeWireImage(image) {
	const raw = String(image.data).replaceAll(/\s+/g, "");
	const bytes = Buffer.from(raw, "base64");
	if (bytes.length === 0 || bytes.toString("base64") !== raw) {
		throw new QueuePlusError("INVALID_IMAGE_BASE64", ATTACHMENT_REFUSAL_MESSAGES.INVALID_IMAGE_BASE64);
	}
	return {
		data: new Uint8Array(bytes),
		mediaType: image.mediaType,
		...(typeof image.name === "string" && image.name !== "" ? { name: image.name } : {}),
	};
}

/**
 * Replace the editable text of one content array while preserving attachments.
 *
 * The editor shows the joined text blocks. Saving writes ONE text block where
 * the first text block used to be (or appends it when the message carried no
 * text at all) and leaves every image/file block exactly where it was. An empty
 * save is only legal when the message keeps at least one attachment; it then
 * drops the text blocks and returns the attachment-only content.
 *
 * @param content - the queued row's current wire content blocks.
 * @param text - the new text as typed in the inline editor.
 * @returns replacement content blocks.
 */
export function mergeEditedText(content, text) {
	const blocks = Array.isArray(content) ? content : [];
	const next = text;
	const hasText = blocks.some((block) => block?.type === "text");
	if (next.trim() === "") {
		// An image-only / file-only message may be saved after deleting the caption.
		return blocks.filter((block) => block?.type !== "text");
	}
	if (!hasText) {
		// A message that carried no text gets its first text block after the attachments.
		return [...blocks, { type: "text", text: next }];
	}
	const out = [];
	let written = false;
	for (const block of blocks) {
		if (block?.type === "text") {
			if (!written) {
				out.push({ type: "text", text: next });
				written = true;
			}
			continue;
		}
		out.push(block);
	}
	return out;
}

/**
 * Plan one single-splice move of a displayed queue row **before another row id**.
 *
 * This is the drag-and-drop primitive both reference implementations use: the
 * client names a stable target id (or null for "to the end") instead of an
 * index, so a concurrent claim cannot turn the move into a wrong-position move.
 * Moving inside one `splice` keeps it atomic in the durable log.
 *
 * @param rows - current `next-turn` message array.
 * @param itemId - identity of the row to move.
 * @param beforeItemId - insert before this id; null appends to the tail.
 * @returns the splice plan, or undefined when the move is a no-op.
 * @throws {QueuePlusError} when the row or the target is no longer pending.
 */
export function planMoveBefore(rows, itemId, beforeItemId) {
	const list = Array.isArray(rows) ? rows : [];
	const from = list.findIndex((message) => message.id === itemId);
	if (from === -1) throw new QueuePlusError("QUEUE_ITEM_NOT_FOUND", "这条排队消息可能已经开始发送了");
	if (beforeItemId === itemId) return undefined;
	let to;
	if (beforeItemId === null || beforeItemId === undefined) {
		to = list.length - 1;
	} else {
		const targetIndex = list.findIndex((message) => message.id === beforeItemId);
		if (targetIndex === -1) throw new QueuePlusError("QUEUE_ITEM_NOT_FOUND", "目标位置已变化，请重试");
		to = targetIndex > from ? targetIndex - 1 : targetIndex;
	}
	if (to === from) return undefined;
	const start = Math.min(from, to);
	const end = Math.max(from, to);
	const slice = list.slice(start, end + 1);
	const [moving] = slice.splice(from - start, 1);
	slice.splice(to - start, 0, moving);
	return { from, to, start, deleteCount: end - start + 1, inserted: slice };
}

/**
 * Plan one single-splice move by one slot (the ↑/↓ keyboard fallback).
 *
 * @param rows - current `next-turn` message array.
 * @param itemId - identity of the row to move.
 * @param direction - `up` (towards the head) or `down` (towards the tail).
 * @returns the splice plan, or undefined when the move is a no-op at an edge.
 * @throws {QueuePlusError} when the row is not pending.
 */
export function planMove(rows, itemId, direction) {
	const list = Array.isArray(rows) ? rows : [];
	const from = list.findIndex((message) => message.id === itemId);
	if (from === -1) throw new QueuePlusError("QUEUE_ITEM_NOT_FOUND", "这条排队消息可能已经开始发送了");
	const to = from + (direction === "up" ? -1 : 1);
	if (to < 0 || to >= list.length) return undefined;
	const beforeItemId = direction === "up" ? list[from - 1].id : (list[from + 2]?.id ?? null);
	return planMoveBefore(list, itemId, beforeItemId);
}

/** Compact, JSON-safe description of the pending queue (diagnostics only). */
export function describeQueue(agent, ctx) {
	const rows = agent?.inbox?.nextTurn ?? [];
	return {
		version: VERSION,
		attachmentsReady: typeof ctx?.get?.("attachments")?.saveImages === "function",
		sessionId: agent?.session?.id,
		nextTurn: rows.map((message) => ({
			id: message.id,
			content: (message.content ?? []).map((block) => block?.type === "text"
				? { type: "text", text: block.text }
				: { type: block?.type, attachmentId: block?.attachment?.attachmentId, name: block?.attachment?.name, bytes: block?.attachment?.bytes }),
			text: textOfContent(message.content),
			attachments: (message.content ?? [])
				.filter((block) => block?.type !== "text" && block?.attachment !== undefined)
				.map((block) => ({ type: block.type, attachmentId: block.attachment.attachmentId, name: block.attachment.name, bytes: block.attachment.bytes, mediaType: block.attachment.mediaType })),
		})),
		nextStepCount: (agent?.inbox?.nextStep ?? []).length,
	};
}

/* ------------------------------------------------------------------ */
/* infrastructure                                                      */
/* ------------------------------------------------------------------ */

/** Deep-freeze a detached clone; the Inbox publishes immutable messages. */
function freezeMessage(message) {
	let copy;
	try {
		copy = structuredClone(message);
	} catch {
		copy = JSON.parse(JSON.stringify(message));
	}
	const walk = (value) => {
		if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
		Object.freeze(value);
		for (const key of Object.keys(value)) walk(value[key]);
		return value;
	};
	return walk(copy);
}

/** Resolve one live Agent (resuming a cold Session when the Host can). */
async function resolveAgent(ctx, sessionId) {
	const agents = ctx.get?.("agents") ?? ctx.agents;
	if (agents === undefined) throw new QueuePlusError("HOST_UNAVAILABLE", "Host 的 agents 服务不可用");
	const live = agents.get(sessionId);
	if (live !== undefined) return { agent: live, agents };
	let found;
	try {
		found = await agents.resolveAgent(sessionId);
	} catch {
		found = undefined;
	}
	if (found !== undefined && found.agent !== undefined) return { agent: found.agent, agents };
	throw new QueuePlusError("SESSION_NOT_LIVE", "请先打开这条会话（未在运行的会话无法修改排队消息）");
}

/**
 * The shipped ownership gate: a subagent-owned Session routes through subagent
 * delivery, and only a continuable child keeps user-mutable pending input.
 */
function assertQueueMutable(ctx, agents, agent) {
	const session = agent.session;
	let owned = session.header?.origin === "subagent";
	if (!owned) {
		const parentId = session.header?.parentSession;
		const parent = parentId === undefined ? undefined : agents.get(parentId);
		owned = parent !== undefined && agents.isOwnedBy(agent.id, parent) === true;
	}
	if (!owned) return;
	const projections = ctx.get?.("sessionProjections") ?? ctx.sessionProjections;
	let identity;
	try {
		identity = projections?.snapshot?.(session, ["subagent"])?.values?.subagent;
	} catch {
		identity = undefined;
	}
	if (identity?.mode !== "continuable" || !session.isOwnSeq(identity.seq)) {
		throw new QueuePlusError("SUBAGENT_LOCKED", "这是子代理会话，排队消息由子代理投递控制");
	}
}

/** Locate one pending message in either inbox list, or throw. */
function locateMessage(agent, itemId) {
	const inbox = agent.inbox;
	const message = inbox.nextTurn.find((item) => item.id === itemId)
		?? inbox.nextStep.find((item) => item.id === itemId);
	if (message === undefined) throw new QueuePlusError("QUEUE_ITEM_NOT_FOUND", "这条排队消息可能已经开始发送了");
	return message;
}

/**
 * Apply one edit request: text, kept attachments, and newly added images.
 *
 * New images are admitted through the deployment attachment store first, so a
 * refused image never changes the queued message. The message is re-located
 * after the asynchronous admission because the turn boundary may have claimed
 * it meanwhile; the edit then applies as one durable inbox replacement.
 */
async function applyEdit(ctx, agent, request) {
	if (typeof request.text !== "string") throw new QueuePlusError("INVALID_REQUEST", "text 必须是字符串");
	if (request.text.length > MAX_TEXT_CHARS) throw new QueuePlusError("INVALID_REQUEST", "编辑后的文本过长");
	locateMessage(agent, request.itemId);
	const additions = request.addImages ?? [];
	let imageBlocks = [];
	if (additions.length > 0) {
		const inputs = additions.map(decodeWireImage);
		let refs;
		try {
			refs = await ctx.attachments.saveImages(inputs);
		} catch (error) {
			if (ctx.attachments?.isAttachmentError?.(error) === true) {
				const code = error?.code ?? "IMAGE_REFUSED";
				throw new QueuePlusError(code, ATTACHMENT_REFUSAL_MESSAGES[code] ?? String(error?.message ?? error));
			}
			throw error;
		}
		imageBlocks = refs.map((attachment) => ({ type: "image", attachment }));
	}
	// The save above awaited; the row may have started sending in the meantime.
	const message = locateMessage(agent, request.itemId);
	const edited = request.keep === undefined && additions.length === 0
		? mergeEditedText(message.content, request.text)
		: buildEditedContent(message.content, request.text, request.keep, imageBlocks);
	if (!hasPromptContent(edited)) {
		throw new QueuePlusError("EMPTY_CONTENT", "编辑后的消息不能是空的（至少保留文字或附件）");
	}
	assertImageBudget(ctx, edited);
	const replaced = agent.inbox.replace(request.itemId, freezeMessage({ ...message, content: edited }));
	if (replaced !== true) throw new QueuePlusError("QUEUE_ITEM_NOT_FOUND", "这条排队消息可能已经开始发送了");
	return { edited: true, itemId: request.itemId, content: edited, addedImages: imageBlocks.length };
}

/** Apply one move request over the displayed next-turn rows. */
function applyMove(agent, request) {
	const inbox = agent.inbox;
	const plan = request.beforeItemId !== undefined
		? planMoveBefore(inbox.nextTurn, request.itemId, request.beforeItemId)
		: planMove(inbox.nextTurn, request.itemId, request.direction);
	if (plan === undefined) return { moved: false, itemId: request.itemId };
	inbox.splice("next-turn", plan.start, plan.deleteCount, plan.inserted);
	return { moved: true, itemId: request.itemId, from: plan.from, to: plan.to };
}

/** Locate one pending message across both inbox lists. */
function locatePending(inbox, itemId) {
	for (const target of ["next-turn", "next-step"]) {
		const rows = target === "next-turn" ? inbox.nextTurn : inbox.nextStep;
		const index = rows.findIndex((message) => message.id === itemId);
		if (index !== -1) return { target, index, message: rows[index] };
	}
	return undefined;
}

/**
 * Apply one remove request and stash the row for the one-level undo.
 *
 * The stash lives in this Host process and expires with `UNDO_TTL_MS`; it only
 * ever holds a detached clone of a pending input (never transcript content).
 */
function applyRemove(agent, sessionId, request) {
	const inbox = agent.inbox;
	const located = locatePending(inbox, request.itemId);
	if (located === undefined) throw new QueuePlusError("QUEUE_ITEM_NOT_FOUND", "这条排队消息可能已经开始发送了");
	const removed = inbox.remove(request.itemId);
	if (removed !== true) throw new QueuePlusError("QUEUE_ITEM_NOT_FOUND", "这条排队消息可能已经开始发送了");
	lastRemoved.set(sessionId, {
		message: freezeMessage(located.message),
		index: located.index,
		target: located.target,
		at: Date.now(),
	});
	return { removed: true, itemId: request.itemId, canUndo: true, target: located.target };
}

/** Restore the last removed pending message at its original position. */
function applyUndoRemove(agent, sessionId) {
	const stash = lastRemoved.get(sessionId);
	if (stash === undefined) throw new QueuePlusError("NO_UNDO", "没有可撤销的删除");
	if (Date.now() - stash.at > UNDO_TTL_MS) {
		lastRemoved.delete(sessionId);
		throw new QueuePlusError("NO_UNDO", "撤销窗口已过期");
	}
	const inbox = agent.inbox;
	if (locatePending(inbox, stash.message.id) !== undefined) {
		lastRemoved.delete(sessionId);
		throw new QueuePlusError("QUEUE_ITEM_EXISTS", "这条消息已经在队列中");
	}
	const rows = stash.target === "next-turn" ? inbox.nextTurn : inbox.nextStep;
	const index = Math.min(Math.max(0, stash.index), rows.length);
	inbox.splice(stash.target, index, 0, [stash.message]);
	lastRemoved.delete(sessionId);
	return { restored: true, itemId: stash.message.id, index, target: stash.target };
}

/**
 * Wake a parked queue without changing its visible order.
 *
 * After the user stops a turn, DSH keeps pending next-turn input in the Inbox
 * but does not start a new turn by itself: the queue is "paused". The public
 * Agent API only wakes the driver through `followup()`, which appends a
 * message. So the Host appends a short-lived synthetic wake message, lets the
 * wake claim the real head synchronously (the driver claims one next-turn row
 * before its first await), then removes the synthetic row before any model
 * request can see it. Net effect: order preserved, turn starts with the real
 * head, and the rest of the queue keeps draining at turn boundaries.
 */
function applyResume(agent) {
	if (agent.status === "running") return { resumed: false, reason: "running" };
	const inbox = agent.inbox;
	const rows = [...inbox.nextTurn];
	if (rows.length === 0) return { resumed: false, reason: "empty" };
	const head = rows[0];
	const marker = freezeMessage({
		...head,
		id: "dsh-queue-plus-resume-" + randomUUID(),
		content: Array.isArray(head.content) ? head.content : [],
	});
	agent.followup(marker);
	const markerRemoved = inbox.remove(marker.id) === true;
	return { resumed: true, headId: head.id, markerRemoved };
}

/* ------------------------------------------------------------------ */
/* HTTP                                                                */
/* ------------------------------------------------------------------ */

/** Read a bounded JSON body. */
function readJson(request) {
	return new Promise((resolve, reject) => {
		const decoder = new TextDecoder();
		let text = "";
		let bytes = 0;
		let settled = false;
		const fail = (error) => {
			if (settled) return;
			settled = true;
			reject(error);
		};
		request.on("data", (chunk) => {
			if (settled) return;
			bytes += typeof chunk === "string" ? new TextEncoder().encode(chunk).length : chunk.byteLength;
			if (bytes > MAX_BODY_BYTES) {
				fail(new QueuePlusError("INVALID_REQUEST", "请求体过大"));
				return;
			}
			text += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
		});
		request.on("error", (error) => fail(error));
		request.on("end", () => {
			if (settled) return;
			settled = true;
			try {
				text += decoder.decode();
				resolve(JSON.parse(text));
			} catch {
				reject(new QueuePlusError("INVALID_REQUEST", "请求体不是合法 JSON"));
			}
		});
	});
}

function decodeInput(value) {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new QueuePlusError("INVALID_REQUEST", "请求体必须是对象");
	}
	const input = value;
	if (typeof input.sessionId !== "string" || input.sessionId === "") {
		throw new QueuePlusError("INVALID_REQUEST", "sessionId 不能为空");
	}
	if (typeof input.action !== "string" || !ACTIONS.has(input.action)) {
		throw new QueuePlusError("INVALID_REQUEST", "未知的 action");
	}
	if (input.action === "edit") {
		if (typeof input.itemId !== "string" || input.itemId === "") throw new QueuePlusError("INVALID_REQUEST", "itemId 不能为空");
		let keep;
		if (input.keep !== undefined) {
			if (!Array.isArray(input.keep) || input.keep.length > 200) throw new QueuePlusError("INVALID_REQUEST", "keep 必须是数组");
			keep = input.keep.map((id) => {
				if (typeof id !== "string" || id === "") throw new QueuePlusError("INVALID_REQUEST", "keep 中的附件 id 必须是字符串");
				return id;
			});
		}
		let addImages;
		if (input.addImages !== undefined) {
			if (!Array.isArray(input.addImages) || input.addImages.length > MAX_ADDED_IMAGES) {
				throw new QueuePlusError("INVALID_REQUEST", "addImages 必须是最多 " + String(MAX_ADDED_IMAGES) + " 项的数组");
			}
			addImages = input.addImages.map((image) => {
				if (typeof image !== "object" || image === null) throw new QueuePlusError("INVALID_REQUEST", "addImages 的每一项必须是对象");
				if (typeof image.data !== "string" || image.data === "") throw new QueuePlusError("INVALID_REQUEST", "图片 data 必须是非空 base64 字符串");
				if (typeof image.mediaType !== "string" || image.mediaType === "") throw new QueuePlusError("INVALID_REQUEST", "图片 mediaType 不能为空");
				if (image.name !== undefined && typeof image.name !== "string") throw new QueuePlusError("INVALID_REQUEST", "图片 name 必须是字符串");
				return { data: image.data, mediaType: image.mediaType, ...(image.name === undefined ? {} : { name: image.name }) };
			});
		}
		return {
			action: "edit",
			sessionId: input.sessionId,
			itemId: input.itemId,
			text: input.text,
			...(keep === undefined ? {} : { keep }),
			...(addImages === undefined ? {} : { addImages }),
		};
	}
	if (input.action === "move") {
		if (typeof input.itemId !== "string" || input.itemId === "") throw new QueuePlusError("INVALID_REQUEST", "itemId 不能为空");
		if (Object.hasOwn(input, "beforeItemId")) {
			if (input.beforeItemId !== null && typeof input.beforeItemId !== "string") {
				throw new QueuePlusError("INVALID_REQUEST", "beforeItemId 必须是字符串或 null");
			}
			if (input.beforeItemId === "") throw new QueuePlusError("INVALID_REQUEST", "beforeItemId 不能为空字符串");
			return { action: "move", sessionId: input.sessionId, itemId: input.itemId, beforeItemId: input.beforeItemId };
		}
		if (input.direction !== "up" && input.direction !== "down") throw new QueuePlusError("INVALID_REQUEST", "direction 必须是 up 或 down");
		return { action: "move", sessionId: input.sessionId, itemId: input.itemId, direction: input.direction };
	}
	if (input.action === "remove") {
		if (typeof input.itemId !== "string" || input.itemId === "") throw new QueuePlusError("INVALID_REQUEST", "itemId 不能为空");
		return { action: "remove", sessionId: input.sessionId, itemId: input.itemId };
	}
	if (input.action === "undoRemove") return { action: "undoRemove", sessionId: input.sessionId };
	if (input.action === "resume") return { action: "resume", sessionId: input.sessionId };
	return { action: "inspect", sessionId: input.sessionId };
}

const STATUS_BY_CODE = {
	AGENT_BUSY: 423,
	SESSION_NOT_LIVE: 409,
	SUBAGENT_LOCKED: 409,
	QUEUE_ITEM_NOT_FOUND: 409,
	EMPTY_CONTENT: 409,
	NO_UNDO: 409,
	QUEUE_ITEM_EXISTS: 409,
	ATTACHMENT_CHANGED: 409,
	INVALID_IMAGE_BASE64: 400,
	TOO_MANY_IMAGES: 400,
	IMAGES_TOO_LARGE: 400,
	UNSUPPORTED_IMAGE_TYPE: 400,
	IMAGE_DIMENSION_TOO_LARGE: 400,
	IMAGE_PIXELS_TOO_LARGE: 400,
	IMAGE_TOO_LARGE: 400,
	INVALID_REQUEST: 400,
	HOST_UNAVAILABLE: 503,
};

function sendJson(response, status, value) {
	response.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store",
	});
	response.end(JSON.stringify(value));
}

/** Same-origin fence: browsers send Origin on every POST; local bridges omit it. */
function sameOrigin(request) {
	const origin = request.headers?.origin;
	if (typeof origin !== "string" || origin === "" || origin === "null") return true;
	const host = request.headers?.host;
	return typeof host === "string" && (origin === `http://${host}` || origin === `https://${host}`);
}

async function handleRequest(ctx, request, response) {
	if (request.method !== "POST") {
		response.writeHead(405, { allow: "POST" });
		response.end();
		return;
	}
	const contentType = request.headers?.["content-type"];
	if (typeof contentType !== "string" || !contentType.toLowerCase().startsWith("application/json")) {
		sendJson(response, 415, { ok: false, error: { code: "INVALID_REQUEST", message: "需要 application/json" } });
		return;
	}
	if (!sameOrigin(request)) {
		sendJson(response, 403, { ok: false, error: { code: "FORBIDDEN", message: "仅允许同源请求" } });
		return;
	}
	try {
		const input = decodeInput(await readJson(request));
		const { agent, agents } = await resolveAgent(ctx, input.sessionId);
		let value;
		if (input.action === "inspect") {
			value = describeQueue(agent, ctx);
		} else {
			assertQueueMutable(ctx, agents, agent);
			// Everything below is synchronous: the Inbox is read and mutated in one
			// event-loop turn, so a turn-boundary claim cannot interleave the move.
			switch (input.action) {
				case "edit": value = await applyEdit(ctx, agent, input); break;
				case "move": value = applyMove(agent, input); break;
				case "remove": value = applyRemove(agent, input.sessionId, input); break;
				case "undoRemove": value = applyUndoRemove(agent, input.sessionId); break;
				case "resume": value = applyResume(agent); break;
				default: throw new QueuePlusError("INVALID_REQUEST", "未知的 action");
			}
		}
		sendJson(response, 200, { ok: true, value });
	} catch (error) {
		const code = error instanceof QueuePlusError ? error.code : "INTERNAL";
		sendJson(response, code === "INTERNAL" ? 500 : (STATUS_BY_CODE[code] ?? 400), {
			ok: false,
			error: { code, message: error instanceof Error ? error.message : String(error) },
		});
	}
}

/** One route per process, whichever mount claimed it first. */
let routeClaimed = false;

export const inject = ["agents", "webServer", "attachments"];

export function apply(ctx) {
	const webServer = ctx.get?.("webServer") ?? ctx.webServer;
	if (webServer === undefined) return;
	ctx.effect(() => {
		if (routeClaimed) return;
		routeClaimed = true;
		const release = webServer.register({
			kind: "exact",
			path: ROUTE,
			handler: (request, response) => handleRequest(ctx, request, response),
		});
		return () => {
			routeClaimed = false;
			release();
		};
	}, "queue-plus: HTTP route");
}

export const ROUTE_PATH = ROUTE;

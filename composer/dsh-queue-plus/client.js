window.__ModuleLoader__.load({
	id: "dsh-queue-plus",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const React = require("react");
		const { useEffect, useMemo, useRef, useState } = React;
		const h = React.createElement;

		/**
		 * dsh-queue-plus — Client half.
		 *
		 * Replaces the shipped QueueDock in the SAME slot cell: the slot kind is
		 * "list", its cell key is the entry id, and the lowest live priority wins
		 * the cell. Registering id "queue" at priority -1 therefore shadows the
		 * shipped "queue" entry (priority 0) without touching the shipped package;
		 * unloading this plugin makes the shipped dock reappear.
		 *
		 * Behaviour added over the shipped dock:
		 * - Edit is offered for every queued row, including rows that carry images
		 *   or files. The editor edits only the text; attachments are preserved by
		 *   the Host half and stay visible while editing.
		 * - Up/down actions reorder the queue (Host-side atomic inbox splice).
	 * Everything else (collapse, remove, steer, sending placeholders, image and
	 * file previews) matches the shipped dock's look and behaviour.
	 *
	 * v1.2.3（DSH 0.4.1 适配）：按升级指南 v0.4.1-alpha.1/inbox-admitting-projection，
	 * SessionSnapshot 以对账后的 `inbox`（InboxDisplay）取代 `pendingSubmissions`，
	 * `placement === "transcript"` 已移除。本插件的队列数据源改为 `session.inbox.queue`：
	 * Host `next-turn` 消息（UserMessage，无 requestId）在前，已接受但尚未进 Host inbox
	 * 的本地 `queued` 回显（PendingSubmission，有 requestId）在后；已准入 / 已观察的行
	 * 由 Session 统一对账后不会出现在这里，因此不再手工对账 pendingSubmissions 与
	 * useProjection("inbox")，只按 item 是否带 requestId 拆成 Host 行与本地回显两组。
	 *
	 * v1.2.4（DSH 0.4.0-rc.x 兼容，Windows 实机 0.4.0-rc.2 验证）：0.4.0-rc.x 的 SessionSnapshot
	 * 没有 `inbox`，队列仍来自 `useProjection("inbox")` 的 `next-turn` 与 `state.pendingSubmissions`
	 * （与 rc.x 内置 QueueDock 逐行一致）。以 `pendingSubmissions` 是否仍为数组区分两代快照：
	 * rc.x 恒为数组 → 走旧数据源；0.4.1 已移除该字段 → 走 v1.2.3 的 `session.inbox.queue`。
	 * 该判定在一次 DSH 构建内恒定，hook 顺序稳定；0.4.1 上不再调用 `useProjection("inbox")`。
	 */

		const BUILD = "2026-12-30.2";
		const NS = "queue-plus";
		const ROUTE = "/dsh-queue-plus";
		const EMPTY_QUEUE = [];
		const QUEUE_TEXT_FACTS = {
			collapseWhitespace: true,
			trimWhitespace: true
		};

		/* ---------------------------------------------------------------- */
		/* styles (shipped QueueDock.module.css, re-prefixed + editor)      */
		/* ---------------------------------------------------------------- */

		const CSS = "._0TPaqG_dock{box-sizing:border-box;width:calc(100% - var(--dsh-composer-side-clearance) - var(--dsh-composer-side-clearance) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset));max-width:calc(var(--dsh-composer-card-max-width) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset));margin:0 auto calc(0px - var(--dsh-composer-stack-gap) - 3px);padding:0 var(--dsh-composer-dock-inset);flex:none}._0TPaqG_panel{isolation:isolate;border-radius:var(--dsw-radius-lg) var(--dsw-radius-lg) 0 0;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2);width:100%;padding:2px 0;position:relative;overflow:hidden}._0TPaqG_panel:before{z-index:-1;border-radius:inherit;background:var(--dsw-specific-menu);backdrop-filter:var(--dsw-menu-backdrop-filter);content:\"\";pointer-events:none;position:absolute;inset:0}._0TPaqG_panel:after{border:.5px solid var(--dsw-alias-border-l1);border-radius:inherit;content:\"\";pointer-events:none;border-bottom:none;position:absolute;inset:0}._0TPaqG_header{box-sizing:border-box;border-radius:var(--dsw-radius-md);width:100%;height:36px;color:var(--dsw-alias-label-primary);text-align:left;cursor:pointer;background:0 0;border:none;align-items:center;gap:10px;padding:4px 12px;display:flex}._0TPaqG_header:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}._0TPaqG_header:disabled{cursor:default}._0TPaqG_lead{color:var(--dsw-alias-label-tertiary);flex:none;place-items:center;display:grid}._0TPaqG_count{min-width:0;font-family:Inter, var(--dsw-font-family);flex:auto;font-size:13px;font-weight:500;line-height:24px}._0TPaqG_chevron{width:14px;height:14px;color:var(--dsw-alias-label-tertiary);flex:none;place-items:center;display:grid}._0TPaqG_list{max-height:180px;margin:0;padding:0;list-style:none;overflow-y:auto}._0TPaqG_row{box-sizing:border-box;border-radius:var(--dsw-radius-md);align-items:center;gap:10px;width:100%;min-height:36px;padding:4px 5px 4px 12px;display:flex}._0TPaqG_row+._0TPaqG_row{box-shadow:inset 0 1px 0 var(--dsw-alias-border-l1)}._0TPaqG_attachments{flex:none;gap:4px;min-width:0;max-width:55%;display:flex;overflow:hidden}._0TPaqG_pendingRow ._0TPaqG_attachments{flex-shrink:1}._0TPaqG_file{border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base);box-sizing:border-box;flex:0 180px;align-items:center;gap:4px;min-width:74px;height:24px;padding:0 6px;display:inline-flex;overflow:hidden}._0TPaqG_fileIcon{flex:none;width:16px;height:16px;display:inline-flex}._0TPaqG_fileName{min-width:0;color:var(--dsw-alias-label-primary-dimmed);font:var(--dsw-font-xs-13);text-overflow:ellipsis;white-space:nowrap;overflow:hidden}._0TPaqG_fileSize{color:var(--dsw-alias-label-tertiary);white-space:nowrap;flex:none;font-size:10px}._0TPaqG_thumb{border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-xs);background:var(--dsw-alias-bg-base);object-fit:cover;width:24px;height:24px}._0TPaqG_preview{min-width:0;font:var(--dsw-font-xs-13);font-family:Inter, var(--dsw-font-family);color:var(--dsw-alias-label-primary-dimmed);flex:auto}._0TPaqG_actions{flex:none;align-items:center;gap:10px;display:flex}._0TPaqG_status{color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xs-13);white-space:nowrap;flex:none}._0TPaqG_action{corner-shape:round;width:28px;height:28px;color:var(--dsw-alias-label-tertiary);cursor:pointer;background:0 0;border:none;border-radius:999px;flex:none;place-items:center;padding:0;display:grid}._0TPaqG_action:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}._0TPaqG_action:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}._0TPaqG_action:disabled{cursor:default;opacity:.45}"
			.replaceAll("._0TPaqG_", ".dqp-")
			+ ".dqp-actions{gap:4px}.dqp-editor{box-sizing:border-box;flex:auto;min-width:0;flex-direction:column;gap:3px;display:flex}.dqp-input{box-sizing:border-box;width:100%;min-height:30px;max-height:120px;resize:vertical;border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:var(--dsw-font-xs-13);font-family:Inter, var(--dsw-font-family);padding:5px 8px;margin:0}.dqp-input:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-1px}.dqp-hint{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:14px;white-space:nowrap;text-overflow:ellipsis;overflow:hidden}.dqp-attachments{cursor:default}.dqp-row[data-dqp-busy=true]{opacity:.7}@media (prefers-reduced-motion:no-preference){.dqp-row{transition:background 120ms ease}}.dqp-drag-handle{corner-shape:round;width:20px;height:28px;color:var(--dsw-alias-label-tertiary);cursor:grab;background:0 0;border:none;flex:none;place-items:center;padding:0;display:grid;touch-action:none}.dqp-drag-handle:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);border-radius:999px}.dqp-drag-handle:disabled{cursor:default;opacity:.35}.dqp-drag-handle:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}.dqp-row-dragging{opacity:.55}.dqp-drop-before{box-shadow:inset 0 2px 0 var(--dsw-alias-state-business-primary,#4d8dff)}.dqp-drop-after{box-shadow:inset 0 -2px 0 var(--dsw-alias-state-business-primary,#4d8dff)}.dqp-dragActive{user-select:none}.dqp-paused{box-sizing:border-box;width:100%;min-height:36px;align-items:center;gap:8px;padding:4px 12px;display:flex;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-state-warning-primary,#8a6100);background:color-mix(in srgb,var(--dsw-alias-state-warning-primary,#8a6100) 14%,transparent);border-radius:var(--dsw-radius-md)}.dqp-pausedText{min-width:0;flex:auto;font:var(--dsw-font-xs-13);font-family:Inter, var(--dsw-font-family);color:var(--dsw-alias-label-primary)}.dqp-resume{flex:none;cursor:pointer;border:.5px solid var(--dsw-alias-border-l1);border-radius:999px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:var(--dsw-font-xs-13);padding:3px 10px}.dqp-resume:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}.dqp-resume:disabled{cursor:default;opacity:.45}.dqp-resume:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-1px}.dqp-undo{box-sizing:border-box;width:100%;min-height:34px;align-items:center;gap:8px;padding:3px 12px 3px 14px;display:flex;color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xs-13);font-family:Inter, var(--dsw-font-family)}.dqp-undoText{min-width:0;flex:auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dqp-undoBtn{flex:none;cursor:pointer;border:none;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);font:var(--dsw-font-xs-13);padding:3px 10px}.dqp-undoBtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}.dqp-undoBtn:disabled{cursor:default;opacity:.45}.dqp-undoBtn:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-1px}.dqp-editorAttachments{display:flex;flex-wrap:wrap;align-items:center;gap:5px;min-height:26px}.dqp-editorAttachment{position:relative;display:inline-flex;align-items:center;box-sizing:border-box;padding:1px;border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base)}.dqp-editorAttachment .dqp-thumb{border:none}.dqp-attachmentRemove{position:static;flex:none;width:14px;height:14px;margin:0 3px;display:grid;place-items:center;padding:0;border:none;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.12));color:var(--dsw-alias-label-tertiary,#9a9a9a);cursor:pointer}.dqp-attachmentRemove:hover:not(:disabled){background:var(--dsw-alias-state-error-primary,#c0392b);color:#fff}.dqp-editorAttachment:hover .dqp-attachmentRemove{color:var(--dsw-alias-label-primary,#eee)}.dqp-attachmentRemove:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-1px}.dqp-addImage{display:inline-flex;align-items:center;gap:4px;height:26px;padding:0 8px;border:.5px solid var(--dsw-alias-border-l1);border-radius:999px;background:transparent;color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xs-13);font-family:Inter, var(--dsw-font-family);cursor:pointer}.dqp-addImage:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}.dqp-addImage:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-1px}.dqp-fileInput{display:none}";

		const STYLE_ID = NS;

		function ensureStyle() {
			if (typeof document === "undefined") return;
			if (document.querySelector('style[data-plugin-css="' + STYLE_ID + '"]') !== null) return;
			const tag = document.createElement("style");
			tag.dataset.plugin = NS;
			tag.dataset.pluginCss = STYLE_ID;
			tag.textContent = CSS;
			document.head.appendChild(tag);
		}

		function removeStyle() {
			if (typeof document === "undefined") return;
			document.querySelector('style[data-plugin-css="' + STYLE_ID + '"]')?.remove();
		}

		/* ---------------------------------------------------------------- */
		/* locale                                                           */
		/* ---------------------------------------------------------------- */

		const zh = {
			"queue.count": "{n} 条排队消息",
			"queue.sending": "发送中…",
			"queue.image": "排队消息图片",
			"queue.file": "排队文件 {name}",
			"queue.edit": "编辑排队消息",
			"queue.save": "保存排队消息",
			"queue.cancelEdit": "取消编辑",
			"queue.remove": "删除排队消息",
			"queue.steer": "插话发送",
			"queue.steer.unavailable": "仅运行中可插话发送",
			"queue.editFailed": "编辑失败：这条消息可能已经开始发送。",
			"queue.removeFailed": "删除失败：这条消息可能已经开始发送。",
			"queue.steerFailed": "插话发送失败，请重试。",
			"qp.moveUp": "上移排队消息",
			"qp.moveDown": "下移排队消息",
			"qp.moveFailed": "调整顺序失败：这条消息可能已经开始发送。",
			"qp.editorPlaceholder": "编辑这条排队消息…",
			"qp.attachmentsKept": "保留 {n} 个附件；保存后图片/文件不会丢失",
			"qp.attachmentsKeptNoText": "这条消息只有附件；输入文字后保存会补充说明",
			"qp.editHint": "修改文字，图片/文件原样保留",
			"qp.onlyAttachments": "仅附件",
			"qp.drag": "拖拽排序",
			"qp.dragHint": "按住拖动，插入到目标行之前",
			"qp.dropHint": "松手放到这里",
			"qp.paused": "队列已暂停（后续消息已保留）",
			"qp.pausedHint": "点「继续」按原顺序自动发送",
			"qp.resume": "继续",
			"qp.resumeFailed": "继续失败，请重试。",
			"qp.undoDelete": "已删除一条排队消息",
			"qp.undo": "撤销",
			"qp.undoFailed": "撤销失败：这条消息可能已经开始发送。",
			"qp.addImage": "添加图片",
			"qp.removeAttachment": "移除附件",
			"qp.editorAttachmentsHint": "附件 {n} 个：可移除已有附件，或继续添加图片；保存后立即生效",
			"qp.editorAttachmentsHintEmpty": "可添加图片作为这条排队消息的附件",
			"qp.imageRejected": "添加图片失败：{reason}",
			"error.NO_UNDO": "没有可撤销的删除（或撤销窗口已过期）。",
			"error.QUEUE_ITEM_EXISTS": "这条消息已经在队列中。",
			"error.ATTACHMENT_CHANGED": "附件已变化，请重新打开编辑。",
			"error.INVALID_IMAGE_BASE64": "图片数据不完整，请重新选择。",
			"error.TOO_MANY_IMAGES": "这条排队消息里的图片数量超过限制。",
			"error.IMAGES_TOO_LARGE": "图片总大小超过限制。",
			"error.UNSUPPORTED_IMAGE_TYPE": "不支持这个图片格式（支持 PNG/JPEG/WebP/GIF）。",
			"error.IMAGE_DIMENSION_TOO_LARGE": "图片边长超过限制。",
			"error.IMAGE_PIXELS_TOO_LARGE": "图片像素数超过限制。",
			"error.IMAGE_TOO_LARGE": "图片文件太大。",
			"error.IMAGE_REFUSED": "图片被拒绝，请换一张试试。",
			"error.SESSION_NOT_LIVE": "请先打开这条会话（未在运行的会话无法修改排队消息）。",
			"error.SUBAGENT_LOCKED": "这是子代理会话，排队消息由子代理投递控制。",
			"error.QUEUE_ITEM_NOT_FOUND": "这条排队消息可能已经开始发送了。",
			"error.EMPTY_CONTENT": "编辑后的消息不能为空。",
			"error.generic": "操作失败：{message}"
		};

		const en = {
			"queue.count": "{n} queued messages",
			"queue.sending": "Sending…",
			"queue.image": "Queued message image",
			"queue.file": "Queued file {name}",
			"queue.edit": "Edit queued message",
			"queue.save": "Save queued message",
			"queue.cancelEdit": "Cancel editing",
			"queue.remove": "Remove queued message",
			"queue.steer": "Steer queued message",
			"queue.steer.unavailable": "Steering is available only while the agent is running",
			"queue.editFailed": "Edit failed: this message may have already started sending.",
			"queue.removeFailed": "Removal failed: this message may have already started sending.",
			"queue.steerFailed": "Steering failed. Try again.",
			"qp.moveUp": "Move queued message up",
			"qp.moveDown": "Move queued message down",
			"qp.moveFailed": "Reorder failed: this message may have already started sending.",
			"qp.editorPlaceholder": "Edit this queued message…",
			"qp.attachmentsKept": "{n} attachment(s) kept; images/files survive saving",
			"qp.attachmentsKeptNoText": "This message is attachment-only; save text to add a caption",
			"qp.editHint": "Edit the text; images/files are kept",
			"qp.onlyAttachments": "Attachments only",
			"qp.drag": "Drag to reorder",
			"qp.dragHint": "Drag and drop before a target row",
			"qp.dropHint": "Drop here",
			"qp.paused": "Queue paused (later messages are kept)",
			"qp.pausedHint": "Press Resume to keep sending in order",
			"qp.resume": "Resume",
			"qp.resumeFailed": "Resume failed. Try again.",
			"qp.undoDelete": "Removed a queued message",
			"qp.undo": "Undo",
			"qp.undoFailed": "Undo failed: this message may have already started sending.",
			"qp.addImage": "Add images",
			"qp.removeAttachment": "Remove attachment",
			"qp.editorAttachmentsHint": "{n} attachment(s): remove existing ones or add more images; saving applies immediately",
			"qp.editorAttachmentsHintEmpty": "Add images as attachments for this queued message",
			"qp.imageRejected": "Could not add image: {reason}",
			"error.NO_UNDO": "Nothing to undo (or the undo window expired).",
			"error.QUEUE_ITEM_EXISTS": "This message is already in the queue.",
			"error.ATTACHMENT_CHANGED": "Attachments changed; reopen the editor.",
			"error.INVALID_IMAGE_BASE64": "The image data is incomplete; pick it again.",
			"error.TOO_MANY_IMAGES": "Too many images for one queued message.",
			"error.IMAGES_TOO_LARGE": "The images exceed the total size limit.",
			"error.UNSUPPORTED_IMAGE_TYPE": "Unsupported image type (PNG/JPEG/WebP/GIF).",
			"error.IMAGE_DIMENSION_TOO_LARGE": "Image dimensions exceed the limit.",
			"error.IMAGE_PIXELS_TOO_LARGE": "Image pixel count exceeds the limit.",
			"error.IMAGE_TOO_LARGE": "The image file is too large.",
			"error.IMAGE_REFUSED": "The image was refused; try another one.",
			"error.SESSION_NOT_LIVE": "Open this Session first (a cold Session cannot edit queued messages).",
			"error.SUBAGENT_LOCKED": "This is a subagent Session; its queue is controlled by subagent delivery.",
			"error.QUEUE_ITEM_NOT_FOUND": "This queued message may have already started sending.",
			"error.EMPTY_CONTENT": "The edited message must not be empty.",
			"error.generic": "Operation failed: {message}"
		};

		function tableFor(active) {
			return typeof active === "string" && active.toLowerCase().startsWith("zh") ? zh : en;
		}

		function fill(text, slots) {
			if (!slots) return text;
			let out = text;
			for (const [name, value] of Object.entries(slots)) out = out.split("{" + name + "}").join(String(value));
			return out;
		}

		/* ---------------------------------------------------------------- */
		/* wire                                                             */
		/* ---------------------------------------------------------------- */

		async function queueRpc(body) {
			const response = await fetch(ROUTE, {
				method: "POST",
				credentials: "same-origin",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body)
			});
			let envelope = null;
			try {
				envelope = await response.json();
			} catch {
				envelope = null;
			}
			if (envelope && envelope.ok === true) return envelope.value;
			const error = new Error(envelope?.error?.message ?? "HTTP " + String(response.status));
			error.code = envelope?.error?.code;
			throw error;
		}

		/* ---------------------------------------------------------------- */
		/* content helpers                                                  */
		/* ---------------------------------------------------------------- */

		function textOf(content) {
			if (!Array.isArray(content)) return "";
			return content
				.filter((block) => block?.type === "text" && typeof block.text === "string")
				.map((block) => block.text)
				.join("");
		}

		function hasAttachments(content) {
			return Array.isArray(content) && content.some((block) => block?.type !== "text");
		}

		function queueAttachments(content) {
			const attachments = [];
			for (const block of Array.isArray(content) ? content : []) {
				if (block?.type === "image" && block.attachment !== undefined) attachments.push({ type: "image", attachment: block.attachment });
				if (block?.type === "file" && block.attachment !== undefined) attachments.push({ type: "file", attachment: block.attachment });
			}
			return attachments;
		}

		function fileSizeText(bytes) {
			const value = typeof bytes === "number" && Number.isFinite(bytes) ? bytes : 0;
			if (value < 1024) return value + " B";
			if (value < 1024 * 1024) return (value / 1024).toFixed(value < 10 * 1024 ? 1 : 0) + " KB";
			return (value / (1024 * 1024)).toFixed(1) + " MB";
		}

		/* ---------------------------------------------------------------- */
		/* image editing helpers                                            */
		/* ---------------------------------------------------------------- */

		const ACCEPTED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
		/** Deployment default source limit (attachment-local maxImageBytes). */
		const MAX_IMAGE_SOURCE_BYTES = 20 * 1024 * 1024;
		let draftAttachmentKey = 1;

		function readFileAsDataUrl(file) {
			return new Promise((resolve, reject) => {
				const reader = new FileReader();
				reader.onload = () => resolve(String(reader.result ?? ""));
				reader.onerror = () => reject(reader.error ?? new Error("file read failed"));
				reader.readAsDataURL(file);
			});
		}

		/** Split one `data:<media>;base64,<payload>` URL into its wire parts. */
		function splitDataUrl(dataUrl) {
			const comma = dataUrl.indexOf(",");
			if (comma === -1) return null;
			const meta = dataUrl.slice(5, comma);
			const parts = meta.split(";");
			if (!parts.includes("base64")) return null;
			return { mediaType: parts[0] ?? "", data: dataUrl.slice(comma + 1) };
		}

		/* ---------------------------------------------------------------- */
		/* icons                                                            */
		/* ---------------------------------------------------------------- */

		const ICON_PATHS = {
			queue: ["M2.5 4h11", "M2.5 8h11", "M2.5 12h7"],
			chevronDown: ["M4 6l4 4 4-4"],
			chevronUp: ["M4 10l4-4 4 4"],
			edit: ["M10.6 2.9l2.5 2.5", "M12.1 1.4l2.5 2.5-8.3 8.3-3.2.7.7-3.2 8.3-8.3z"],
			trash: ["M2.8 4.4h10.4", "M6 4.4V2.8h4v1.6", "M4.1 4.4l.7 8.2h6.4l.7-8.2"],
			send: ["M14 2L7.2 14l-1.6-4.9L1 7.6 14 2z"],
			check: ["M2.8 8.4l3.4 3.2L13.4 4"],
			close: ["M3.5 3.5l9 9", "M12.5 3.5l-9 9"],
			up: ["M8 13V3", "M3.8 7.2L8 3l4.2 4.2"],
			down: ["M8 3v10", "M3.8 8.8L8 13l4.2-4.2"],
			file: ["M4 1.8h5.2L12 4.6v9.6H4V1.8z", "M9.2 1.8v2.8H12"],
			grip: ["M6 4.2v7.6", "M10 4.2v7.6"],
			play: ["M5.6 3.4l7 4.6-7 4.6z"],
			plus: ["M8 3.5v9", "M3.5 8h9"],
			undo: ["M6 4.2L2.8 7.4 6 10.6", "M2.8 7.4h6.1a3.9 3.9 0 0 1 0 7.8H6.5"]
		};

		function Icon({ name, size = 14 }) {
			const paths = ICON_PATHS[name] ?? [];
			return h(
				"svg",
				{
					width: size,
					height: size,
					viewBox: "0 0 16 16",
					fill: "none",
					stroke: "currentColor",
					strokeWidth: 1.4,
					strokeLinecap: "round",
					strokeLinejoin: "round",
					"aria-hidden": true
				},
				paths.map((d, index) => h("path", { key: index, d }))
			);
		}

		function Action({ icon, label, title, disabled, onClick, action, iconSize = 14 }) {
			return h(
				"button",
				{
					type: "button",
					className: "dqp-action",
					"aria-label": label,
					title: title ?? label,
					disabled: disabled === true,
					onClick,
					"data-dqp-action": action
				},
				h(Icon, { name: icon, size: iconSize })
			);
		}

		function QueueThumb({ attachment, loadImage, label }) {
			const [url, setUrl] = useState(null);
			useEffect(() => {
				let alive = true;
				Promise.resolve()
					.then(() => loadImage(attachment))
					.then(
						(resolved) => {
							if (alive && typeof resolved === "string") setUrl(resolved);
						},
						() => {}
					);
				return () => {
					alive = false;
				};
			}, [attachment, loadImage]);
			if (url === null) return h("span", { className: "dqp-thumb", "aria-hidden": true });
			return h("img", { className: "dqp-thumb", src: url, alt: label });
		}

		function QueueFile({ attachment, label }) {
			return h(
				"span",
				{ className: "dqp-file", "aria-label": label, title: attachment.name },
				h("span", { className: "dqp-fileIcon", "aria-hidden": true }, h(Icon, { name: "file", size: 14 })),
				h("span", { className: "dqp-fileName" }, attachment.name ?? ""),
				h("span", { className: "dqp-fileSize" }, fileSizeText(attachment.bytes))
			);
		}

		/* ---------------------------------------------------------------- */
		/* inline editor                                                    */
		/* ---------------------------------------------------------------- */

		function InlineEditor({
			value,
			label,
			placeholder,
			onChange,
			onSave,
			onCancel,
			saveDisabled,
			hint,
			attachments,
			onRemoveAttachment,
			onAddImages,
			onImageRejected,
			loadImage,
			tr
		}) {
			const ref = useRef(null);
			const fileRef = useRef(null);
			useEffect(() => {
				const node = ref.current;
				if (node === null) return;
				node.focus();
				try {
					node.setSelectionRange(node.value.length, node.value.length);
				} catch {
					// Ignore browsers without selection APIs on textarea.
				}
			}, []);
			const handleFiles = async (event) => {
				const files = Array.from(event.target.files ?? []);
				event.target.value = "";
				const added = [];
				for (const file of files) {
					if (!ACCEPTED_IMAGE_TYPES.has(file.type)) {
						onImageRejected("UNSUPPORTED_IMAGE_TYPE");
						continue;
					}
					if (file.size > MAX_IMAGE_SOURCE_BYTES) {
						onImageRejected("IMAGE_TOO_LARGE");
						continue;
					}
					try {
						const dataUrl = await readFileAsDataUrl(file);
						const split = splitDataUrl(dataUrl);
						if (split === null || split.mediaType === "") {
							onImageRejected("INVALID_IMAGE_BASE64");
							continue;
						}
						added.push({
							key: "new:" + String(draftAttachmentKey++),
							kind: "new",
							type: "image",
							mediaType: split.mediaType,
							name: file.name,
							data: split.data,
							previewUrl: dataUrl
						});
					} catch {
						onImageRejected("IMAGE_REFUSED");
					}
				}
				if (added.length > 0) onAddImages(added);
			};
			const chips = (attachments ?? []).map((item) => h(
				"div",
				{
					key: item.key,
					className: "dqp-editorAttachment",
					"data-dqp-editor-attachment": "",
					"data-dqp-attachment-kind": item.type,
					"data-dqp-attachment-key": item.key
				},
				[
					item.kind === "new"
						? h("img", {
							key: "img",
							className: "dqp-thumb",
							src: item.previewUrl,
							alt: tr("queue.image")
						})
						: item.type === "image"
							? h(QueueThumb, {
								key: "thumb",
								attachment: item.attachment,
								loadImage,
								label: tr("queue.image")
							})
							: h(QueueFile, {
								key: "file",
								attachment: item.attachment,
								label: fill(tr("queue.file"), { name: item.attachment?.name })
							}),
					h("button", {
						key: "remove",
						type: "button",
						className: "dqp-attachmentRemove",
						"data-dqp-action": "remove-attachment",
						"aria-label": tr("qp.removeAttachment"),
						title: tr("qp.removeAttachment"),
						onClick: () => {
							onRemoveAttachment(item.key);
						}
					}, h(Icon, { name: "close", size: 9 }))
				]
			));
			return h(
				"div",
				{ className: "dqp-editor", "data-dqp-editor": "" },
				[
					h("textarea", {
						key: "input",
						ref,
						className: "dqp-input",
						rows: 2,
						value,
						"aria-label": label,
						placeholder,
						spellCheck: false,
						"data-dqp-input": "",
						onChange: (event) => onChange(event.target.value),
						onKeyDown: (event) => {
							if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent?.isComposing) {
								event.preventDefault();
								if (!saveDisabled) onSave();
								return;
							}
							if (event.key === "Escape") {
								event.preventDefault();
								onCancel();
							}
						}
					}),
					h("div", { key: "attachments", className: "dqp-editorAttachments", "data-dqp-editor-attachments": "" }, [
						...chips,
						h("button", {
							key: "add",
							type: "button",
							className: "dqp-addImage",
							"data-dqp-action": "add-image",
							title: tr("qp.addImage"),
							onClick: () => {
								fileRef.current?.click();
							}
						}, [h(Icon, { key: "icon", name: "plus", size: 12 }), tr("qp.addImage")]),
						h("input", {
							key: "file",
							ref: fileRef,
							type: "file",
							className: "dqp-fileInput",
							"data-dqp-image-input": "",
							accept: [...ACCEPTED_IMAGE_TYPES].join(","),
							multiple: true,
							onChange: (event) => {
								handleFiles(event);
							}
						})
					]),
					hint === undefined ? null : h("div", { key: "hint", className: "dqp-hint", "data-dqp-hint": "" }, hint)
				]
			);
		}

		/* ---------------------------------------------------------------- */
		/* dock                                                             */
		/* ---------------------------------------------------------------- */

		function errorText(tr, error, fallback) {
			const code = error?.code;
			const key = code === undefined ? undefined : "error." + String(code);
			const specific = key === undefined ? undefined : tr(key);
			if (specific !== undefined && specific !== key) return specific;
			const generic = tr("error.generic");
			if (error?.message !== undefined && error.message !== "" && generic !== "error.generic") {
				return fill(generic, { message: error.message });
			}
			return fallback ?? String(error?.message ?? error);
		}

		function QueuePlusDock(props) {
			const useSession = props.useSession;
			const updateQueue = props.updateQueue;
			const notify = props.notify;
			const loadImage = props.loadImage;
			const renderFactorySlot = props.renderFactorySlot;
			const allT = props.t;
			const tr = typeof allT === "function" ? allT : (key, slots) => fill(key, slots);
			const sessionId = props.sessionId;

			// DSH 0.4.1：`session.inbox`（InboxDisplay）已由 Session 统一对账本地提交、Host inbox
			// 投影与持久 user/message 历史；见文件头 v1.2.3 说明。
			// DSH 0.4.0-rc.x：`pendingSubmissions` 仍是数组、没有 `state.inbox`，走旧数据源；见 v1.2.4。
			const inboxDisplay = useSession((state) => state.inbox);
			const pendingSubmissions = useSession((state) => state.pendingSubmissions);
			const legacyInbox = Array.isArray(pendingSubmissions);
			// 条件在一次 DSH 构建内恒定；0.4.1 不再调用已无意义的 inbox 投影。
			const inboxProjection = legacyInbox && typeof props.useProjection === "function"
				? props.useProjection("inbox")
				: undefined;
			const running = useSession((state) => state.running);
			const queueMutable = useSession((state) => state.subagent === null || state.subagent.address.mode === "continuable");

			// 0.4.1：Host 行（UserMessage）无 requestId；本地回显（PendingSubmission）有 requestId。
			// 0.4.0-rc.x：与 rc.x 内置 QueueDock 相同——Host next-turn 行剔除已在 transcript 里的
			// 本地回显；本地 queued 回显剔除已被 Host 准入的。
			const queue = useMemo(() => {
				if (!legacyInbox) return (inboxDisplay?.queue ?? EMPTY_QUEUE).filter((item) => !("requestId" in item));
				const rows = inboxProjection?.["next-turn"] ?? EMPTY_QUEUE;
				const inChat = new Set(pendingSubmissions.filter((item) => item.placement === "transcript").map((item) => item.requestId));
				return inChat.size === 0 ? rows : rows.filter(({ source }) => source.kind !== "user" || !("rpcId" in source) || !inChat.has(source.rpcId));
			}, [inboxDisplay, inboxProjection, legacyInbox, pendingSubmissions]);
			const pendingQueue = useMemo(() => {
				if (!legacyInbox) return (inboxDisplay?.queue ?? EMPTY_QUEUE).filter((item) => "requestId" in item);
				const admitted = new Set(queue.flatMap(({ source }) => (source.kind === "user" && "rpcId" in source ? [source.rpcId] : [])));
				return pendingSubmissions.filter((submission) => submission.placement === "queued" && !admitted.has(submission.requestId));
			}, [inboxDisplay, legacyInbox, pendingSubmissions, queue]);

			const rowCount = queue.length + pendingQueue.length;
			const [editing, setEditing] = useState(null);
			const [busy, setBusy] = useState(null);
			const [collapsed, setCollapsed] = useState(true);
			const [undo, setUndo] = useState(null);
			const [paused, setPaused] = useState(false);
			const [resumeBusy, setResumeBusy] = useState(false);
			const [drag, setDrag] = useState(null);
			const dragState = useRef(null);
			const listId = React.useId();

			useEffect(() => {
				if (rowCount === 0 && !collapsed) setCollapsed(true);
				if (editing !== null && (!queueMutable || !queue.some((row) => row.id === editing.id))) setEditing(null);
			}, [collapsed, editing, queue, queueMutable, rowCount]);

			// A parked queue (the user stopped the turn) keeps its pending input but
			// no driver wakes it. Show the reference-style "paused" banner only after
			// a short quiet window so the ordinary turn-boundary handoff does not
			// flash it.
			useEffect(() => {
				if (running || rowCount === 0) {
					setPaused(false);
					return undefined;
				}
				const timer = setTimeout(() => setPaused(true), 600);
				return () => clearTimeout(timer);
			}, [running, rowCount]);

			// The one-level undo toast expires on its own.
			useEffect(() => {
				if (undo === null) return undefined;
				const timer = setTimeout(() => setUndo(null), 8000);
				return () => clearTimeout(timer);
			}, [undo]);

			// Support hook for live diagnostics and the E2E harness.
			useEffect(() => {
				globalThis.__DQP_DEBUG__ = {
					build: BUILD,
					sessionId,
					mounted: true,
					queueMutable,
					running,
					paused,
					undo: undo === null ? null : undo.itemId,
					dragging: drag === null ? null : { id: drag.id, beforeId: drag.beforeId },
					order: queue.map((row) => row.id),
					rows: queue.map((row) => ({
						id: row.id,
						text: textOf(row.content),
						attachments: queueAttachments(row.content).map((item) => ({
							type: item.type,
							attachmentId: item.attachment?.attachmentId,
							name: item.attachment?.name
						}))
					})),
					pending: pendingQueue.length,
					collapsed,
					editing: editing === null ? null : editing.id,
					editingAttachments: editing === null ? 0 : (editing.attachments?.length ?? 0),
					busy
				};
			});

			useEffect(() => {
				globalThis.__DQP_MOUNTED__ = BUILD;
				return () => {
					if (globalThis.__DQP_DEBUG__ !== undefined) globalThis.__DQP_DEBUG__.mounted = false;
				};
			}, []);

			if (rowCount === 0 && undo === null) return null;

			const interactionActive = queueMutable && (editing !== null || busy !== null || drag !== null);
			const expanded = !collapsed || interactionActive;
			const listVisible = rowCount === 1 || expanded;
			const dragEnabled = queueMutable && rowCount > 1 && pendingQueue.length === 0 && busy === null && editing === null;

			const runAction = async (itemId, action, failure) => {
				setBusy(itemId);
				try {
					await action();
					return true;
				} catch (error) {
					notify("error", failure ?? errorText(tr, error));
					return false;
				} finally {
					setBusy((current) => (current === itemId ? null : current));
				}
			};

			const saveEdit = async () => {
				if (editing === null) return;
				const row = queue.find((item) => item.id === editing.id);
				if (row === undefined) {
					setEditing(null);
					return;
				}
				const draftAttachments = editing.attachments ?? [];
				if (draftAttachments.length === 0 && editing.text.trim() === "") return;
				const keep = draftAttachments
					.filter((item) => item.kind === "existing")
					.map((item) => item.attachment?.attachmentId)
					.filter((id) => typeof id === "string");
				const addImages = draftAttachments
					.filter((item) => item.kind === "new")
					.map((item) => ({ data: item.data, mediaType: item.mediaType, name: item.name }));
				const saved = await runAction(editing.id, async () => {
					await queueRpc({ action: "edit", sessionId, itemId: editing.id, text: editing.text, keep, addImages });
				}, tr("queue.editFailed"));
				if (saved) setEditing(null);
			};

			const moveRow = (row, direction) => runAction(row.id, async () => {
				await queueRpc({ action: "move", sessionId, itemId: row.id, direction });
			}, tr("qp.moveFailed"));

			// Drag-and-drop reorder: the drag names the row it is dropped on
			// (beforeItemId), which is stable against a concurrent claim; the Host
			// performs one atomic Inbox splice.
			const moveRowBefore = (itemId, beforeItemId) => runAction(itemId, async () => {
				await queueRpc({ action: "move", sessionId, itemId, beforeItemId });
			}, tr("qp.moveFailed"));

			const beginDrag = (event, row) => {
				if (!dragEnabled || event.button !== 0) return;
				event.preventDefault();
				const rows = [...document.querySelectorAll("[data-dqp-row]:not([data-dqp-pending])")];
				const items = rows
					.map((node) => ({ id: node.getAttribute("data-dqp-item-id"), rect: node.getBoundingClientRect() }))
					.filter((item) => typeof item.id === "string" && item.id !== "");
				const state = { id: row.id, beforeId: null, items };
				dragState.current = state;
				setDrag({ id: row.id, beforeId: null });
				const onMove = (moveEvent) => {
					const current = dragState.current;
					if (current === null) return;
					let beforeId = null;
					for (const item of current.items) {
						if (item.id === current.id) continue;
						if (moveEvent.clientY < item.rect.top + item.rect.height / 2) {
							beforeId = item.id;
							break;
						}
					}
					if (beforeId !== current.beforeId) {
						current.beforeId = beforeId;
						setDrag({ id: current.id, beforeId });
					}
				};
				const finish = (commit) => {
					window.removeEventListener("pointermove", onMove);
					window.removeEventListener("pointerup", onUp);
					window.removeEventListener("pointercancel", onCancel);
					window.removeEventListener("keydown", onKey);
					const current = dragState.current;
					dragState.current = null;
					setDrag(null);
					if (!commit || current === null) return;
					const fromIndex = queue.findIndex((item) => item.id === current.id);
					const targetIndex = current.beforeId === null ? queue.length : queue.findIndex((item) => item.id === current.beforeId);
					// Dropping onto itself or onto the row right after the dragged one
					// leaves the order unchanged.
					if (fromIndex === -1 || targetIndex === -1 || targetIndex === fromIndex || targetIndex === fromIndex + 1) return;
					moveRowBefore(current.id, current.beforeId);
				};
				const onUp = () => finish(true);
				const onCancel = () => finish(false);
				const onKey = (keyEvent) => {
					if (keyEvent.key === "Escape") finish(false);
				};
				window.addEventListener("pointermove", onMove);
				window.addEventListener("pointerup", onUp);
				window.addEventListener("pointercancel", onCancel);
				window.addEventListener("keydown", onKey);
			};

			const removeRow = (row) => runAction(row.id, async () => {
				await queueRpc({ action: "remove", sessionId, itemId: row.id });
				setUndo({ itemId: row.id });
			}, tr("queue.removeFailed"));

			const undoRemove = async () => {
				if (undo === null || undo.busy === true) return;
				setUndo({ itemId: undo.itemId, busy: true });
				try {
					await queueRpc({ action: "undoRemove", sessionId });
					setUndo(null);
				} catch (error) {
					setUndo(null);
					notify("error", tr("qp.undoFailed"));
				}
			};

			const resume = async () => {
				if (resumeBusy) return;
				setResumeBusy(true);
				try {
					await queueRpc({ action: "resume", sessionId });
				} catch (error) {
					notify("error", tr("qp.resumeFailed"));
				} finally {
					setResumeBusy(false);
				}
			};

			const steerRow = (row) => runAction(row.id, async () => {
				await updateQueue(row.id, { kind: "steer" });
			}, tr("queue.steerFailed"));

			const renderPreview = (text) => renderFactorySlot("conversation.user.text", {
				text,
				facts: QUEUE_TEXT_FACTS,
				interactive: false,
				ellipsis: true
			});

			const rowFor = (row, index) => {
				const attachments = queueAttachments(row.content);
				const text = textOf(row.content);
				const editingThis = editing !== null && editing.id === row.id;
				const buttons = [];
				if (editingThis) {
					buttons.push(h(Action, {
						key: "save",
						icon: "check",
						action: "save",
						label: tr("queue.save"),
						disabled: busy !== null || ((editing.attachments?.length ?? 0) === 0 && editing.text.trim() === ""),
						onClick: () => {
							saveEdit();
						}
					}));
					buttons.push(h(Action, {
						key: "cancel",
						icon: "close",
						action: "cancel",
						label: tr("queue.cancelEdit"),
						disabled: busy !== null,
						onClick: () => {
							setEditing(null);
						}
					}));
				} else {
					if (rowCount > 1) {
						buttons.push(h(Action, {
							key: "up",
							icon: "up",
							action: "up",
							label: tr("qp.moveUp"),
							disabled: busy !== null || index === 0,
							onClick: () => {
								moveRow(row, "up");
							}
						}));
						buttons.push(h(Action, {
							key: "down",
							icon: "down",
							action: "down",
							label: tr("qp.moveDown"),
							disabled: busy !== null || index === queue.length - 1,
							onClick: () => {
								moveRow(row, "down");
							}
						}));
					}
					buttons.push(h(Action, {
						key: "edit",
						icon: "edit",
						action: "edit",
						label: tr("queue.edit"),
						disabled: busy !== null,
						onClick: () => {
							setEditing({
								id: row.id,
								text,
								attachments: attachments.map((item, attachmentIndex) => ({
									key: "existing:" + String(item.attachment?.attachmentId) + ":" + String(attachmentIndex),
									kind: "existing",
									type: item.type,
									attachment: item.attachment
								}))
							});
						}
					}));
					buttons.push(h(Action, {
						key: "remove",
						icon: "trash",
						action: "remove",
						label: tr("queue.remove"),
						disabled: busy !== null,
						onClick: () => {
							removeRow(row);
						}
					}));
					buttons.push(h(Action, {
						key: "steer",
						icon: "send",
						action: "steer",
						label: tr("queue.steer"),
						title: running ? tr("queue.steer") : tr("queue.steer.unavailable"),
						disabled: busy !== null || !running,
						onClick: () => {
							steerRow(row);
						}
					}));
				}
				const attachmentCount = attachments.length;
				let hint;
				if (editingThis) {
					const draftCount = editing.attachments?.length ?? 0;
					hint = draftCount === 0
						? tr("qp.editorAttachmentsHintEmpty")
						: fill(tr("qp.editorAttachmentsHint"), { n: draftCount });
				}
				const isDragging = drag !== null && drag.id === row.id;
				const dropBefore = drag !== null && drag.beforeId === row.id;
				const dropAfter = drag !== null && drag.beforeId === null && index === queue.length - 1 && drag.id !== row.id;
				const rowClass = "dqp-row"
					+ (isDragging ? " dqp-row-dragging" : "")
					+ (dropBefore ? " dqp-drop-before" : "")
					+ (dropAfter ? " dqp-drop-after" : "");
				return h(
					"li",
					{
						key: row.id,
						className: rowClass,
						"data-dqp-row": "",
						"data-dqp-item-id": row.id,
						"data-dqp-busy": busy === row.id ? "true" : undefined,
						"data-dqp-dragging": isDragging ? "true" : undefined
					},
					[
						queueMutable && rowCount > 1
							? h("button", {
								key: "drag",
								type: "button",
								className: "dqp-drag-handle",
								"data-dqp-drag-handle": "",
								"data-dqp-item-id": row.id,
								"aria-label": tr("qp.drag"),
								title: tr("qp.dragHint"),
								disabled: !dragEnabled || editingThis,
								onPointerDown: (event) => {
									beginDrag(event, row);
								}
							}, h(Icon, { name: "grip" }))
							: null,
						rowCount === 1
							? h("span", { key: "lead", className: "dqp-lead", "aria-hidden": true }, h(Icon, { name: "queue" }))
							: null,
						attachmentCount > 0
							? h("span", { key: "attachments", className: "dqp-attachments" }, attachments.map((item, attachmentIndex) =>
								item.type === "image"
									? h(QueueThumb, {
										key: item.attachment.attachmentId + ":" + attachmentIndex,
										attachment: item.attachment,
										loadImage,
										label: tr("queue.image")
									})
									: h(QueueFile, {
										key: item.attachment.attachmentId + ":" + item.attachment.name + ":" + attachmentIndex,
										attachment: item.attachment,
										label: fill(tr("queue.file"), { name: item.attachment.name })
									})
							))
							: null,
						editingThis
							? h(InlineEditor, {
								key: "editor",
								value: editing.text,
								label: tr("queue.edit"),
								placeholder: tr("qp.editorPlaceholder"),
								hint,
								attachments: editing.attachments ?? [],
								loadImage,
								tr,
								onChange: (value) => {
									setEditing((current) => (current === null ? current : { ...current, text: value }));
								},
								onRemoveAttachment: (key) => {
									setEditing((current) => (current === null
										? current
										: { ...current, attachments: (current.attachments ?? []).filter((item) => item.key !== key) }));
								},
								onAddImages: (items) => {
									setEditing((current) => (current === null
										? current
										: { ...current, attachments: [...(current.attachments ?? []), ...items] }));
								},
								onImageRejected: (code) => {
									notify("error", fill(tr("qp.imageRejected"), { reason: errorText(tr, { code }) }));
								},
								onSave: () => {
									saveEdit();
								},
								onCancel: () => {
									setEditing(null);
								},
								saveDisabled: busy !== null || ((editing.attachments?.length ?? 0) === 0 && editing.text.trim() === "")
							})
							: h("span", { key: "preview", className: "dqp-preview" }, renderPreview(text)),
						queueMutable && buttons.length > 0
							? h("div", { key: "actions", className: "dqp-actions", "data-dqp-actions": "" }, buttons)
							: null
					]
				);
			};

			const rowForPending = (submission) => h(
				"li",
				{
					key: submission.requestId,
					className: "dqp-row dqp-pendingRow",
					"data-submission-echo": "",
					"data-dqp-pending": ""
				},
				[
					rowCount === 1
						? h("span", { key: "lead", className: "dqp-lead", "aria-hidden": true }, h(Icon, { name: "queue" }))
						: null,
					submission.attachments.length > 0
						? h("span", { key: "attachments", className: "dqp-attachments" }, submission.attachments.map((attachment, index) =>
							attachment.type === "image"
								? h("img", {
									key: "img:" + String(attachment.value?.previewUrl) + ":" + String(index),
									className: "dqp-thumb",
									src: attachment.value?.previewUrl,
									alt: tr("queue.image")
								})
								: h(QueueFile, {
									key: "file:" + String(attachment.value?.attachmentId) + ":" + String(index),
									attachment: attachment.value,
									label: fill(tr("queue.file"), { name: attachment.value?.name })
								})
						))
						: null,
					h("span", { key: "preview", className: "dqp-preview" }, renderPreview(submission.text)),
					h("span", { key: "status", className: "dqp-status", role: "status" }, tr("queue.sending")),
					queueMutable
						? h("div", { key: "actions", className: "dqp-actions" }, [
							h(Action, { key: "edit", icon: "edit", action: "edit", label: tr("queue.edit"), title: tr("queue.sending"), disabled: true }),
							h(Action, { key: "remove", icon: "trash", action: "remove", label: tr("queue.remove"), title: tr("queue.sending"), disabled: true }),
							h(Action, { key: "steer", icon: "send", action: "steer", label: tr("queue.steer"), title: tr("queue.sending"), disabled: true })
						])
						: null
				]
			);

			return h(
				"div",
				{ className: "dqp-dock" + (drag === null ? "" : " dqp-dragActive"), "data-queue-dock": "", "data-dqp": "" },
				h(
					"div",
					{ className: "dqp-panel" },
					paused
						? h("div", { key: "paused", className: "dqp-paused", "data-dqp-paused": "", role: "status" }, [
							h("span", { key: "text", className: "dqp-pausedText" }, tr("qp.paused")),
							h("button", {
								key: "resume",
								type: "button",
								className: "dqp-resume",
								"data-dqp-action": "resume",
								title: tr("qp.pausedHint"),
								disabled: resumeBusy,
								onClick: () => {
									resume();
								}
							}, tr("qp.resume"))
						])
						: null,
					rowCount > 1
						? h(
							"button",
							{
								type: "button",
								className: "dqp-header",
								"aria-controls": listId,
								"aria-expanded": expanded,
								disabled: interactionActive,
								onClick: () => {
									setCollapsed((value) => !value);
								}
							},
							[
								h("span", { key: "lead", className: "dqp-lead", "aria-hidden": true }, h(Icon, { name: "queue" })),
								h("span", { key: "count", className: "dqp-count" }, fill(tr("queue.count"), { n: rowCount })),
								!listVisible && pendingQueue.length > 0
									? h("span", { key: "status", className: "dqp-status", role: "status" }, tr("queue.sending"))
									: null,
								h("span", { key: "chevron", className: "dqp-chevron", "aria-hidden": true }, h(Icon, { name: expanded ? "chevronDown" : "chevronUp" }))
							]
						)
						: null,
					h(
						"ul",
						{ id: listId, className: "dqp-list", hidden: !listVisible },
						[
							listVisible ? queue.map(rowFor) : null,
							listVisible ? pendingQueue.map(rowForPending) : null
						].flat().filter((node) => node !== null)
					),
					undo === null
						? null
						: h("div", { key: "undo", className: "dqp-undo", "data-dqp-undo": "", role: "status" }, [
							h("span", { key: "text", className: "dqp-undoText" }, tr("qp.undoDelete")),
							h("button", {
								key: "undo",
								type: "button",
								className: "dqp-undoBtn",
								"data-dqp-action": "undo",
								disabled: undo.busy === true,
								onClick: () => {
									undoRemove();
								}
							}, tr("qp.undo"))
						])
				)
			);
		}

		/* ---------------------------------------------------------------- */
		/* plugin                                                          */
		/* ---------------------------------------------------------------- */

		const inject = ["slots", "locale", "sessions", "uiConversation"];

		function apply(ctx) {
			console.info("[queue-plus] client bundle " + BUILD);
			// A page can materialize the same plugin bundle for more than one Host
			// row; a second registration with the same cell id would throw. Release
			// the guard when this registration is disposed so disable/enable works.
			if (globalThis.__DSH_QUEUE_PLUS_APPLIED__ === true) return;
			globalThis.__DSH_QUEUE_PLUS_APPLIED__ = true;
			ctx.effect(() => () => {
				globalThis.__DSH_QUEUE_PLUS_APPLIED__ = false;
			}, "queue-plus: release the apply guard");
			ensureStyle();
			ctx.effect(() => () => removeStyle(), "queue-plus: styles");
			ctx.effect(() => ctx.locale.register(NS, { zh, en }), "queue-plus: dictionaries");

			const kit = {
				sessions: ctx.sessions,
				uiConversation: ctx.uiConversation
			};

			ctx.slots.inject("conversation.input.dock", () => ctx.slots.register({
				name: "conversation.input.dock",
				id: "queue",
				order: 20,
				// Lower than the shipped QueueDock's default (0): the cell "queue"
				// renders the lowest live priority, so this entry replaces it.
				priority: -1,
				locale: NS,
				inject: (sessionId) => {
					const actx = kit.sessions.scope(sessionId);
					if (actx === undefined) throw new Error('queue-plus: session "' + String(sessionId) + '" resolved no scope');
					const conversation = actx.get("conversation");
					if (conversation === undefined) throw new Error("queue-plus: conversation service unavailable");
					return {
						updateQueue: (itemId, action) => conversation.updateQueue(itemId, action),
						notify: (level, text) => conversation.input.for(actx).notify(level, text),
						loadImage: (attachment) => kit.uiConversation.imageUrl(sessionId, attachment)
					};
				}
			}, QueuePlusDock), "queue-plus: enhanced queue dock");
		}

		exports.apply = apply;
		exports.inject = inject;
		exports.BUILD = BUILD;
		exports.QUEUE_TEXT_FACTS = QUEUE_TEXT_FACTS;
		exports.tableFor = tableFor;
		exports.textOf = textOf;
		exports.hasAttachments = hasAttachments;
		exports.queueAttachments = queueAttachments;
		return module.exports;
	}
});

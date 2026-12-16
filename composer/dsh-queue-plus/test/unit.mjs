import assert from "node:assert/strict";
import {
	VERSION,
	buildEditedContent,
	mergeEditedText,
	planMove,
	planMoveBefore,
	hasPromptContent,
	textOfContent,
	hasAttachments,
	describeQueue,
} from "../index.js";

let passed = 0;
const test = (name, fn) => {
	try {
		fn();
		passed += 1;
		console.log("PASS  " + name);
	} catch (error) {
		console.error("FAIL  " + name);
		console.error(error);
		process.exitCode = 1;
	}
};

const image = (id) => ({ type: "image", attachment: { attachmentId: id, mediaType: "image/png", bytes: 10, name: id + ".png" } });
const file = (id) => ({ type: "file", attachment: { attachmentId: id, bytes: 2048, name: id + ".pdf" } });
const text = (value) => ({ type: "text", text: value });

test("text-only edit replaces the single text block", () => {
	assert.deepEqual(mergeEditedText([text("old")], "new"), [text("new")]);
});

test("multi text blocks collapse into the first position", () => {
	assert.deepEqual(mergeEditedText([text("a"), text("b")], "z"), [text("z")]);
});

test("image before text keeps the image first", () => {
	assert.deepEqual(mergeEditedText([image("i1"), text("old")], "new"), [image("i1"), text("new")]);
});

test("text before image keeps the image last", () => {
	assert.deepEqual(mergeEditedText([text("old"), image("i1")], "new"), [text("new"), image("i1")]);
});

test("image-only message gains text after the attachment", () => {
	assert.deepEqual(mergeEditedText([image("i1")], "caption"), [image("i1"), text("caption")]);
});

test("empty save on an image message drops only text blocks", () => {
	assert.deepEqual(mergeEditedText([text("old"), image("i1"), text("tail")], ""), [image("i1")]);
});

test("mixed attachments survive in order", () => {
	const content = [text("old"), image("i1"), file("f1"), image("i2")];
	const next = mergeEditedText(content, "new");
	assert.deepEqual(next, [text("new"), image("i1"), file("f1"), image("i2")]);
	assert.equal(hasAttachments(next), true);
});

test("hasPromptContent rejects blank text-only content", () => {
	assert.equal(hasPromptContent([text("   ")]), false);
	assert.equal(hasPromptContent([text(" x ")]), true);
	assert.equal(hasPromptContent([image("i1")]), true);
	assert.equal(hasPromptContent([]), false);
});

test("textOfContent joins text blocks only", () => {
	assert.equal(textOfContent([text("a"), image("i1"), text("b")]), "ab");
});

const rows = (ids) => ids.map((id) => ({ id, content: [text(id)] }));

test("planMove up moves the row towards the head", () => {
	const plan = planMove(rows(["a", "b", "c"]), "c", "up");
	assert.deepEqual(plan, { from: 2, to: 1, start: 1, deleteCount: 2, inserted: [rows(["a", "b", "c"])[2], rows(["a", "b", "c"])[1]] });
});

test("planMove down moves the row towards the tail", () => {
	const plan = planMove(rows(["a", "b", "c"]), "a", "down");
	assert.deepEqual(plan, { from: 0, to: 1, start: 0, deleteCount: 2, inserted: [rows(["a", "b", "c"])[1], rows(["a", "b", "c"])[0]] });
});

test("planMove at the edges is a no-op", () => {
	assert.equal(planMove(rows(["a", "b"]), "a", "up"), undefined);
	assert.equal(planMove(rows(["a", "b"]), "b", "down"), undefined);
});

test("planMove of a single row is a no-op", () => {
	assert.equal(planMove(rows(["a"]), "a", "up"), undefined);
});

test("planMove of a missing row throws", () => {
	assert.throws(() => planMove(rows(["a"]), "gone", "up"), /已经开始发送/);
});

test("planMoveBefore down: moving the head before a later row", () => {
	const plan = planMoveBefore(rows(["a", "b", "c"]), "a", "c");
	assert.deepEqual(plan, { from: 0, to: 1, start: 0, deleteCount: 2, inserted: [rows(["a", "b", "c"])[1], rows(["a", "b", "c"])[0]] });
});

test("planMoveBefore up: moving a later row before the head", () => {
	const plan = planMoveBefore(rows(["a", "b", "c"]), "c", "a");
	assert.deepEqual(plan, { from: 2, to: 0, start: 0, deleteCount: 3, inserted: [rows(["a", "b", "c"])[2], rows(["a", "b", "c"])[0], rows(["a", "b", "c"])[1]] });
});

test("planMoveBefore null appends to the tail", () => {
	const plan = planMoveBefore(rows(["a", "b", "c"]), "a", null);
	assert.deepEqual(plan.inserted.map((row) => row.id), ["b", "c", "a"]);
	assert.deepEqual(plan, { from: 0, to: 2, start: 0, deleteCount: 3, inserted: plan.inserted });
});

test("planMoveBefore a neighbouring position in drop direction is a no-op", () => {
	assert.equal(planMoveBefore(rows(["a", "b", "c"]), "a", "b"), undefined);
	assert.equal(planMoveBefore(rows(["a", "b", "c"]), "c", null), undefined);
	assert.equal(planMoveBefore(rows(["a", "b", "c"]), "b", "b"), undefined);
});

test("planMoveBefore a vanished target throws", () => {
	assert.throws(() => planMoveBefore(rows(["a", "b"]), "a", "gone"), /目标位置已变化/);
});

test("planMoveBefore a vanished row throws", () => {
	assert.throws(() => planMoveBefore(rows(["a"]), "gone", null), /已经开始发送/);
});

test("buildEditedContent keeps retained attachments in their original positions", () => {
	const content = [text("old"), image("i1"), file("f1"), image("i2")];
	const next = buildEditedContent(content, "new", ["i1", "i2"]);
	assert.deepEqual(next, [text("new"), image("i1"), image("i2")]);
});

test("buildEditedContent keeps every attachment when keep is undefined", () => {
	const content = [image("i1"), text("old")];
	assert.deepEqual(buildEditedContent(content, "new"), [image("i1"), text("new")]);
});

test("buildEditedContent removes text blocks when the new text is empty", () => {
	const content = [text("old"), image("i1")];
	assert.deepEqual(buildEditedContent(content, "", ["i1"]), [image("i1")]);
});

test("buildEditedContent appends text when the message had no text block", () => {
	const content = [image("i1")];
	assert.deepEqual(buildEditedContent(content, "caption", ["i1"]), [image("i1"), text("caption")]);
});

test("buildEditedContent appends newly admitted image blocks at the end", () => {
	const content = [text("old"), image("i1")];
	const added = { type: "image", attachment: { attachmentId: "i2", mediaType: "image/png", bytes: 10 } };
	assert.deepEqual(buildEditedContent(content, "new", ["i1"], [added]), [text("new"), image("i1"), added]);
});

test("buildEditedContent rejects keeping an attachment that is gone", () => {
	assert.throws(
		() => buildEditedContent([image("i1")], "new", ["gone"]),
		(error) => error.code === "ATTACHMENT_CHANGED",
	);
});

test("buildEditedContent can drop every attachment", () => {
	const content = [text("old"), image("i1")];
	assert.deepEqual(buildEditedContent(content, "new", []), [text("new")]);
});

test("describeQueue reports the Host protocol version", () => {
	assert.equal(VERSION, "1.2.1");
	const agent = { session: { id: "s1" }, inbox: { nextTurn: [], nextStep: [] } };
	assert.equal(describeQueue(agent).version, VERSION);
});

test("describeQueue reports whether the attachment store can admit images", () => {
	const agent = { session: { id: "s1" }, inbox: { nextTurn: [], nextStep: [] } };
	assert.equal(describeQueue(agent, undefined).attachmentsReady, false);
	const ctx = { get: () => ({ saveImages: () => Promise.resolve([]) }) };
	assert.equal(describeQueue(agent, ctx).attachmentsReady, true);
});

test("describeQueue reports order, text and attachment identity", () => {
	const agent = {
		session: { id: "s1" },
		inbox: {
			nextTurn: [{ id: "m1", content: [text("hi"), image("i1")] }],
			nextStep: [],
		},
	};
	const described = describeQueue(agent);
	assert.equal(described.sessionId, "s1");
	assert.equal(described.nextTurn.length, 1);
	assert.equal(described.nextTurn[0].text, "hi");
	assert.deepEqual(described.nextTurn[0].content.map((block) => block.type), ["text", "image"]);
	assert.equal(described.nextTurn[0].attachments[0].attachmentId, "i1");
	assert.equal(described.nextStepCount, 0);
});

console.log("\n" + passed + " passed");

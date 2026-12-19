/**
 * Windows contract probe: the host half is loaded with only the platform string faked,
 * so the status/capture routes must describe and take the Windows branch.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, "fixtures", "win32-contract.mjs");

let probePromise = null;

/** Run the probe once in a child process; resolves with its parsed report. */
function runProbe() {
	if (probePromise !== null) return probePromise;
	probePromise = new Promise((resolve, reject) => {
		// A cold powershell.exe start plus the Add-Type C# compile inside the capture script
		// takes 7-9 s on an idle Windows machine and well over 20 s under load (Defender scanning,
		// a concurrent install); the probe must not fail merely for being slow.
		execFile(process.execPath, [fixture], { timeout: 120000, encoding: "utf8" }, (error, stdout, stderr) => {
			if (error !== null && error !== undefined) {
				reject(new Error(typeof stderr === "string" && stderr !== "" ? stderr : error.message));
				return;
			}
			resolve(JSON.parse(stdout));
		});
	});
	return probePromise;
}

test("the host reports the Windows capability contract", async () => {
	const probe = await runProbe();
	assert.equal(probe.status.status, 200);
	assert.equal(probe.status.body.platform, "win32");
	assert.equal(probe.status.body.native, true);
	assert.equal(probe.status.body.hide, true);
	assert.equal(probe.status.body.mode, "fullscreen");
	// The capture engine is the compiled helper when one is ready, otherwise PowerShell.
	assert.ok(["native", "powershell"].includes(probe.status.body.engine), "status names the capture engine");
	assert.match(probe.status.body.tool, /(powershell(\.exe)?|dsh-screenshot-native\.exe)$/);
});

test("the capture route takes the Windows branch instead of the unsupported guard", async () => {
	const probe = await runProbe();
	if (probe.capture.status === 200) {
		// On a real Windows host the helper (or PowerShell) exists, so the probe's capture really succeeds.
		assert.match(probe.capture.headers["content-type"], /^image\/png/);
		assert.ok(probe.capture.bytes > 0, "the Windows capture must return the PNG bytes");
		assert.equal(probe.capture.headers["x-dsh-screenshot-mode"], "fullscreen");
	} else {
		// On machines without Windows PowerShell the branch is proven by its runtime failure.
		assert.equal(probe.capture.status, 500, "without PowerShell the capture reports a runtime failure");
		assert.doesNotMatch(probe.capture.body.error, /macOS-only|unavailable on win32/);
		assert.match(probe.capture.body.error, /powershell|ENOENT|spawn/i);
	}
});

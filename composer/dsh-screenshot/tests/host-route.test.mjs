import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const hostPath = join(here, "..", "plugins", "dsh-screenshot", "lib", "index.js");

async function loadHost() {
	const module = await import(pathToFileURL(hostPath).href + "?case=" + String(Math.random()));
	return module.__testing;
}

function fakeResponse() {
	return {
		status: undefined,
		headers: undefined,
		body: undefined,
		writeHead(status, headers) {
			this.status = status;
			this.headers = headers;
		},
		end(body) {
			this.body = body;
		}
	};
}

async function call(testing, options) {
	const request = {
		method: options.method === undefined ? "GET" : options.method,
		url: options.url,
		headers: options.headers === undefined ? {} : options.headers
	};
	const response = fakeResponse();
	await testing.handleRequest(request, response);
	const parsed = typeof response.body === "undefined" ? undefined : JSON.parse(Buffer.isBuffer(response.body) ? response.body.toString("utf8") : String(response.body));
	return { status: response.status, headers: response.headers, body: parsed, raw: response.body };
}

test("status reports the native capability without touching the crosshair", async () => {
	const testing = await loadHost();
	const response = await call(testing, { url: "/dsh-screenshot/status" });
	assert.equal(response.status, 200);
	assert.equal(response.body.ok, true);
	assert.equal(typeof response.body.platform, "string");
	// Windows always resolves a PowerShell candidate (the absolute one under %SystemRoot%),
	// so its native path is advertised on win32 as well.
	assert.equal(response.body.native, process.platform === "win32" || (process.platform === "darwin" && existsSync("/usr/sbin/screencapture")));
});

test("a GET on the capture route is refused before any capture runs", async () => {
	const testing = await loadHost();
	const response = await call(testing, { url: "/dsh-screenshot/native-region" });
	assert.equal(response.status, 405);
});

test("a POST without the guard header is refused", async () => {
	const testing = await loadHost();
	const response = await call(testing, { method: "POST", url: "/dsh-screenshot/native-region" });
	assert.equal(response.status, 400);
	assert.match(response.body.error, /x-dsh-screenshot/);
});

test("a foreign origin is refused on every route", async () => {
	const testing = await loadHost();
	const forStatus = await call(testing, { url: "/dsh-screenshot/status", headers: { origin: "https://evil.example" } });
	assert.equal(forStatus.status, 403);
	const forCapture = await call(testing, { method: "POST", url: "/dsh-screenshot/native-region", headers: { origin: "https://evil.example", "x-dsh-screenshot": "1" } });
	assert.equal(forCapture.status, 403);
});

test("loopback and app origins are accepted", async () => {
	const testing = await loadHost();
	for (const origin of ["dsh-app://app", "http://127.0.0.1:19387", "http://localhost:3000"]) {
		const response = await call(testing, { url: "/dsh-screenshot/status", headers: { origin: origin } });
		assert.equal(response.status, 200, origin + " must be accepted");
	}
});

test("unknown routes answer 404", async () => {
	const testing = await loadHost();
	const response = await call(testing, { url: "/dsh-screenshot/other" });
	assert.equal(response.status, 404);
});

test("the status route never exposes the capture payload", async () => {
	const testing = await loadHost();
	const response = await call(testing, { url: "/dsh-screenshot/status" });
	assert.equal(response.raw.includes("PNG"), false);
	assert.equal(response.headers["cache-control"], "no-store");
});

test("status advertises the window-hiding capability", async () => {
	const testing = await loadHost();
	const response = await call(testing, { url: "/dsh-screenshot/status" });
	assert.equal(response.status, 200);
	assert.equal(typeof response.body.hide, "boolean");
	assert.equal(response.body.hide, testing.hideSupported());
	assert.equal(response.body.hide, process.platform === "win32" || (process.platform === "darwin" && existsSync("/usr/bin/osascript")));
});

test("the hide flag never runs a capture on a GET", async () => {
	const testing = await loadHost();
	const response = await call(testing, { url: "/dsh-screenshot/native-region?hide=1" });
	assert.equal(response.status, 405);
});

test("AppleScript helpers stay pure and correct", async () => {
	const testing = await loadHost();
	assert.equal(testing.parseVisibility("true\n"), true);
	assert.equal(testing.parseVisibility(" FALSE "), false);
	assert.equal(testing.parseVisibility("garbage"), undefined);
	assert.equal(testing.parseVisibility(""), undefined);
	assert.equal(testing.systemEventsTarget(4321), "first process whose unix id is 4321");
	assert.match(testing.systemEventsTarget(0), /process "DeepSeek Harness"/);
	assert.equal(testing.HIDDEN_HEADER, "x-dsh-screenshot-hidden");
});

test("the host resolves the window-owning application pid", async () => {
	const testing = await loadHost();
	const pid = testing.applicationPid();
	assert.ok(Number.isSafeInteger(pid) && pid > 0, "the host must resolve its parent application pid");
	assert.equal(pid, process.ppid);
});

test("platform capabilities describe macOS, Windows, and Linux without touching the host", async () => {
	const testing = await loadHost();
	const powershell = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
	const mac = testing.platformCapabilities("darwin", { exists: () => true, powerShell: () => powershell });
	assert.deepEqual(mac, { native: true, hide: true, mode: "interactive", tool: "/usr/sbin/screencapture" });
	const macWithoutTool = testing.platformCapabilities("darwin", { exists: () => false, powerShell: () => null });
	assert.equal(macWithoutTool.native, false);
	assert.equal(macWithoutTool.mode, null);

	const win = testing.platformCapabilities("win32", { exists: () => false, powerShell: () => powershell });
	assert.equal(win.native, true);
	assert.equal(win.hide, true);
	assert.equal(win.mode, "fullscreen");
	assert.match(win.tool, /powershell\.exe$/);
	const winWithoutPowerShell = testing.platformCapabilities("win32", { exists: () => false, powerShell: () => null });
	assert.equal(winWithoutPowerShell.native, false);
	assert.equal(winWithoutPowerShell.mode, null);

	const linux = testing.platformCapabilities("linux", { exists: () => true, powerShell: () => powershell });
	assert.deepEqual(linux, { native: false, hide: false, mode: null, tool: null });
});

test("the native helper source keeps the PowerShell scripts' contracts", async () => {
	const testing = await loadHost();
	assert.equal(testing.NATIVE_HELPER_NAME, "dsh-screenshot-native.exe");
	assert.match(testing.NATIVE_HELPER_SOURCE, /SetProcessDPIAware\(\)/);
	assert.match(testing.NATIVE_HELPER_SOURCE, /CopyFromScreen\(bounds\.X, bounds\.Y, 0, 0, bitmap\.Size\)/);
	assert.match(testing.NATIVE_HELPER_SOURCE, /ImageFormat\.Png/);
	assert.match(testing.NATIVE_HELPER_SOURCE, /EnumWindows\(/);
	assert.match(testing.NATIVE_HELPER_SOURCE, /FindMainWindow\(int pid\)/);
	assert.match(testing.NATIVE_HELPER_SOURCE, /ShowWindow\(handle, 0\)/);
	// A window hidden while maximized must come back maximized: SW_RESTORE alone would shrink it.
	assert.match(testing.NATIVE_HELPER_SOURCE, /IsZoomed\(handle\) \? 3 : 9/);
	assert.match(testing.NATIVE_HELPER_SOURCE, /SetForegroundWindow\(handle\)/);
});

test("on win32 the compiled helper is preferred over PowerShell and names its engine", async () => {
	const testing = await loadHost();
	const powershell = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
	const helper = "C:\\Users\\u\\AppData\\Local\\dsh-screenshot\\0123456789ab\\dsh-screenshot-native.exe";
	const native = testing.platformCapabilities("win32", { exists: () => false, powerShell: () => powershell, helper: () => helper });
	assert.equal(native.native, true);
	assert.equal(native.hide, true);
	assert.equal(native.mode, "fullscreen");
	assert.equal(native.tool, helper);
	assert.equal(native.engine, "native");
	// Without a compiled helper the PowerShell path serves, and without either nothing does.
	const fallback = testing.platformCapabilities("win32", { exists: () => false, powerShell: () => powershell, helper: () => null });
	assert.equal(fallback.tool, powershell);
	assert.equal(fallback.engine, "powershell");
	const helperOnly = testing.platformCapabilities("win32", { exists: () => false, powerShell: () => null, helper: () => helper });
	assert.equal(helperOnly.native, true);
	assert.equal(helperOnly.engine, "native");
	const neither = testing.platformCapabilities("win32", { exists: () => false, powerShell: () => null, helper: () => null });
	assert.equal(neither.native, false);
	assert.equal(neither.engine, null);
});

test("the helper cache lives under LOCALAPPDATA, keyed by the helper source", async () => {
	const testing = await loadHost();
	const previous = process.env.LOCALAPPDATA;
	try {
		process.env.LOCALAPPDATA = join(tmpdir(), "dsh-screenshot-localappdata");
		const digest = createHash("sha256").update(testing.NATIVE_HELPER_SOURCE).digest("hex").slice(0, 12);
		assert.equal(testing.helperCacheDir(), join(process.env.LOCALAPPDATA, "dsh-screenshot", digest));
		delete process.env.LOCALAPPDATA;
	assert.match(testing.helperCacheDir(), /[\\/]\.dsh-screenshot[\\/][0-9a-f]{12}$/);
	} finally {
		if (previous === undefined) delete process.env.LOCALAPPDATA;
		else process.env.LOCALAPPDATA = previous;
	}
});

test("csc candidates are the .NET Framework 4 compilers under %SystemRoot%, and exist on Windows", async () => {
	const testing = await loadHost();
	for (const candidate of testing.cscCandidates()) {
		assert.match(candidate, /Microsoft\.NET[\\/]Framework(64)?[\\/]v4\.0\.30319[\\/]csc\.exe$/);
	}
	if (process.platform === "win32") assert.ok(testing.cscCandidates().length > 0, "Windows 10/11 ship the .NET Framework 4 compiler");
});

test("status reports the capture mode the client uses to crop", async () => {
	const testing = await loadHost();
	const response = await call(testing, { url: "/dsh-screenshot/status" });
	assert.equal(response.status, 200);
	assert.equal(response.body.mode, testing.capabilities().mode);
	assert.equal(typeof response.body.tool, "string");
	assert.ok(["native", "powershell", null].includes(response.body.engine), "status names the engine that serves captures");
	if (response.body.engine === "native") assert.match(response.body.tool, /dsh-screenshot-native\.exe$/);
});

test("the Windows helper scripts stay complete and platform-correct", async () => {
	const testing = await loadHost();
	assert.match(testing.WINDOWS_CAPTURE_SCRIPT, /SetProcessDPIAware/);
	assert.match(testing.WINDOWS_CAPTURE_SCRIPT, /CopyFromScreen/);
	assert.match(testing.WINDOWS_CAPTURE_SCRIPT, /ImageFormat\]::Png/);
	assert.match(testing.WINDOWS_VISIBILITY_SCRIPT, /EnumWindows/);
	assert.match(testing.WINDOWS_VISIBILITY_SCRIPT, /FindMainWindow/);
	assert.match(testing.WINDOWS_VISIBILITY_SCRIPT, /ShowWindow\(\$handle, 0\)/);
	assert.match(testing.WINDOWS_VISIBILITY_SCRIPT, /ShowWindow\(\$handle, 9\)/);
	assert.match(testing.WINDOWS_VISIBILITY_SCRIPT, /IsWindowVisible/);
	assert.match(testing.WINDOWS_VISIBILITY_SCRIPT, /\[long\]\$WindowHandle = 0/);
	// A window hidden while maximized must come back maximized: SW_RESTORE alone would shrink it.
	assert.match(testing.WINDOWS_VISIBILITY_SCRIPT, /IsZoomed\(IntPtr hWnd\)/);
	assert.match(testing.WINDOWS_VISIBILITY_SCRIPT, /if \(\[DshScreenshotWindow\]::IsZoomed\(\$handle\)\) \{ \[DshScreenshotWindow\]::ShowWindow\(\$handle, 3\) \| Out-Null \}/);
	assert.equal(testing.parseWindowHandle("123456"), 123456);
	assert.equal(testing.parseWindowHandle("unknown"), null);
	assert.equal(testing.parseWindowHandle("0"), null);
});

test("a .ps1 helper is written with a UTF-8 BOM so Windows PowerShell 5.1 cannot misdecode it", async () => {
	const testing = await loadHost();
	const dir = await mkdtemp(join(tmpdir(), "dsh-screenshot-bom-"));
	try {
		const script = await testing.writeScript(dir, "window.ps1", "param($x)\nWrite-Output $x\n");
		const ps1 = await readFile(script);
		assert.deepEqual([...ps1.subarray(0, 3)], [0xef, 0xbb, 0xbf], "the BOM leads the script");
		assert.equal(ps1.subarray(3).toString("utf8"), "param($x)\nWrite-Output $x\n", "the body follows unchanged");
		// Only PowerShell scripts carry the mark; a data file must stay byte-exact.
		const plain = await testing.writeScript(dir, "note.txt", "hello");
		assert.equal(await readFile(plain, "utf8"), "hello");
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

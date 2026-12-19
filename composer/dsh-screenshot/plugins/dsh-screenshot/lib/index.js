/**
 * dsh-screenshot — 宿主（node 侧）半份。
 *
 * 1. 加载心跳：写入 .host-loaded.json，用于确认剖面补丁层是否真的把本插件装进来了。
 * 2. 原生截图路由：在现有 webServer 上注册 /dsh-screenshot/*，把 PNG 字节回传给浏览器半份
 *    （浏览器里拿不到子进程能力）：
 *    - macOS：/usr/sbin/screencapture -i 打开系统十字光标，交互式框选；
 *    - Windows：PowerShell + System.Drawing 抓取整个虚拟桌面，由浏览器半份用同一套裁剪层框选。
 * 3. 可选隐藏本窗口：?hide=1 时先隐藏 DeepSeek Harness 自己，再截图，
 *    截图结束后必定恢复（含失败与异常路径），避免把应用窗口截进画面。
 *    macOS 走 System Events / AppKit，Windows 走 user32 ShowWindow。
 *
 * 浏览器半份优先使用原生路由，原生不可用时回退到 navigator.mediaDevices.getDisplayMedia + 应用内裁剪。
 *
 * @module dsh-screenshot
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Plugin root, derived from this module's own location. */
const PLUGIN_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
/** Loading heartbeat written on every host-side activation. */
const HEARTBEAT = join(PLUGIN_ROOT, ".host-loaded.json");
/** Route prefix owned by this plugin on the shared web server. */
const ROUTE_PREFIX = "/dsh-screenshot";
/** macOS interactive screenshot tool. */
const SCREENCAPTURE = "/usr/sbin/screencapture";
/** AppleScript bridge, used for window visibility control. */
const OSASCRIPT = "/usr/bin/osascript";
/** Interactive region selection, silent, PNG output, written to the given path. */
const CAPTURE_ARGS = ["-i", "-x", "-t", "png"];
/** A human may take a while to drag a region; abort well beyond that. */
const CAPTURE_TIMEOUT_MS = 300000;
/**
 * Window-visibility scripts are short-lived, but every call is a fresh powershell.exe whose
 * Add-Type C# compile alone takes seconds on Windows and far longer under load. A timeout that
 * is too tight makes the restore step give up while the window is still hidden, so wait longer
 * than a hide can ever need; a healthy call still returns as soon as the script exits.
 */
const VISIBILITY_TIMEOUT_MS = 20000;
/** Settle time after hiding so the hide animation cannot appear in the capture. */
const HIDE_SETTLE_MS = 320;
/** Restore attempts before giving up on showing the application again. */
const SHOW_ATTEMPTS = 3;
/** Window hidden for the current capture; restore it by handle so another window of the same process is not picked. */
let hiddenWindowHandle = null;
/** Native helper lifecycle: "idle" until first use, "ready" with its path, or "failed" (PowerShell then serves). */
const nativeHelper = { status: "idle", path: null, promise: null };
/** Cross-origin guard header: a custom header forces a preflight, which this route never grants. */
const GUARD_HEADER = "x-dsh-screenshot";
/** Response header reporting whether the application was hidden for one capture. */
const HIDDEN_HEADER = "x-dsh-screenshot-hidden";
/** Response header reporting how the returned image must be cut ("interactive" or "fullscreen"). */
const MODE_HEADER = "x-dsh-screenshot-mode";
/** Windows PowerShell flags: no profile, no interactive host, script from disk. */
const POWERSHELL_ARGS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"];
/** Relative location of Windows PowerShell under %SystemRoot%. */
const POWERSHELL_RELATIVE = join("System32", "WindowsPowerShell", "v1.0", "powershell.exe");
/**
 * Native Windows helper. A fresh powershell.exe costs 4-6 s to start on some machines
 * (Defender scans every launch), which is the whole perceived delay of a capture; a small
 * .NET executable built once with the csc.exe every Windows 10/11 ships starts in under a
 * second. The helper is compiled on first use, cached per user under %LOCALAPPDATA%, and
 * PowerShell stays the fallback for machines without the .NET Framework compiler.
 */
const NATIVE_HELPER_NAME = "dsh-screenshot-native.exe";
/** The .NET Framework 4 C# compiler: 64-bit first, then the 32-bit installation. */
const CSC_RELATIVE = join("Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
const CSC_RELATIVE32 = join("Microsoft.NET", "Framework", "v4.0.30319", "csc.exe");
const HELPER_COMPILE_TIMEOUT_MS = 60_000;
/** A healthy helper answers in about a second; anything slower is a failure, not a wait. */
const NATIVE_CAPTURE_TIMEOUT_MS = 30_000;
const NATIVE_VISIBILITY_TIMEOUT_MS = 10_000;
/** Longest a request waits for an in-progress compile before using PowerShell instead. */
const HELPER_WAIT_MS = 10_000;
/** Capture mode reported to the client: "interactive" cuts in the OS, "fullscreen" cuts in the page. */
const MODE_INTERACTIVE = "interactive";
const MODE_FULLSCREEN = "fullscreen";

/**
 * Full-desktop capture for Windows, run by Windows PowerShell 5.1.
 * System.Drawing is part of .NET Framework, so it needs no extra install; the DPI call
 * keeps VirtualScreen in physical pixels when the desktop is scaled (125%/150%).
 */
const WINDOWS_CAPTURE_SCRIPT = `param([Parameter(Mandatory=$true)][string]$Out)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class DshScreenshotDpi {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
"@
[DshScreenshotDpi]::SetProcessDPIAware() | Out-Null
$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
try {
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  try { $graphics.CopyFromScreen($bounds.X, $bounds.Y, 0, 0, $bitmap.Size) } finally { $graphics.Dispose() }
  $bitmap.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
} finally {
  $bitmap.Dispose()
}
`;

/**
 * Window visibility control for Windows, run by Windows PowerShell 5.1.
 *
 * The handle is found by enumerating top-level windows of the application pid, not by
 * Process.MainWindowHandle: that property drops to zero as soon as the window is hidden,
 * which would make the restore step impossible. SW_HIDE = 0, SW_RESTORE = 9.
 * A window that was maximized before it was hidden keeps its WS_MAXIMIZE bit, and
 * SW_RESTORE would bring it back at its *normal* size — the application would seem to
 * shrink after every capture. So a zoomed window is shown with SW_SHOWMAXIMIZED = 3.
 */
const WINDOWS_VISIBILITY_SCRIPT = `param([int]$AppPid, [ValidateSet("query","hide","show")][string]$Action, [long]$WindowHandle = 0)
$ErrorActionPreference = "Stop"
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class DshScreenshotWindow {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hWnd, uint command);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  public static IntPtr FindMainWindow(int pid) {
    IntPtr first = IntPtr.Zero;
    IntPtr visible = IntPtr.Zero;
    IntPtr titled = IntPtr.Zero;
    EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
      uint owner;
      GetWindowThreadProcessId(hWnd, out owner);
      if (owner != (uint)pid) return true;
      if (GetWindow(hWnd, 4) != IntPtr.Zero) return true;
      if (first == IntPtr.Zero) first = hWnd;
      if (IsWindowVisible(hWnd)) {
        if (visible == IntPtr.Zero) visible = hWnd;
        if (GetWindowTextLength(hWnd) > 0) {
          titled = hWnd;
          return false;
        }
      }
      return true;
    }, IntPtr.Zero);
    return titled != IntPtr.Zero ? titled : visible != IntPtr.Zero ? visible : first;
  }
}
"@
if ($WindowHandle -ne 0) { $handle = [IntPtr]$WindowHandle } else { $handle = [DshScreenshotWindow]::FindMainWindow($AppPid) }
if ($handle -eq [IntPtr]::Zero) { Write-Output "unknown"; exit 0 }
switch ($Action) {
  "hide" { [DshScreenshotWindow]::ShowWindow($handle, 0) | Out-Null }
  "show" {
    if ([DshScreenshotWindow]::IsZoomed($handle)) { [DshScreenshotWindow]::ShowWindow($handle, 3) | Out-Null }
    else { [DshScreenshotWindow]::ShowWindow($handle, 9) | Out-Null }
    [DshScreenshotWindow]::SetForegroundWindow($handle) | Out-Null
  }
}
if ($Action -eq "hide") { Write-Output ([string]$handle.ToInt64()) }
elseif ([DshScreenshotWindow]::IsWindowVisible($handle)) { Write-Output "true" } else { Write-Output "false" }
`;

/**
 * Source of the native helper (see NATIVE_HELPER_NAME). Same contracts as the two PowerShell
 * scripts above, so the output parsing is shared:
 *   capture <out.png>              -> prints "<width>x<height>", exit 0
 *   window <appPid> hide            -> prints the hidden HWND, or "unknown"
 *   window <appPid> show [hwnd]     -> restores (maximized stays maximized) and focuses, prints "true"/"false"
 *   window <appPid> query [hwnd]    -> prints "true"/"false"
 */
const NATIVE_HELPER_SOURCE = `using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Windows.Forms;
public static class DshScreenshotNative
{
    delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hWnd, uint cmd);
    [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);

    static IntPtr FindMainWindow(int pid)
    {
        IntPtr first = IntPtr.Zero, visible = IntPtr.Zero, titled = IntPtr.Zero;
        EnumWindows(delegate(IntPtr h, IntPtr l)
        {
            uint owner;
            GetWindowThreadProcessId(h, out owner);
            if (owner != (uint)pid) return true;
            if (GetWindow(h, 4) != IntPtr.Zero) return true;
            if (first == IntPtr.Zero) first = h;
            if (IsWindowVisible(h))
            {
                if (visible == IntPtr.Zero) visible = h;
                if (GetWindowTextLength(h) > 0) { titled = h; return false; }
            }
            return true;
        }, IntPtr.Zero);
        return titled != IntPtr.Zero ? titled : visible != IntPtr.Zero ? visible : first;
    }

    public static int Main(string[] args)
    {
        SetProcessDPIAware();
        if (args.Length >= 2 && args[0] == "capture")
        {
            Rectangle bounds = SystemInformation.VirtualScreen;
            using (Bitmap bitmap = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format32bppRgb))
            using (Graphics graphics = Graphics.FromImage(bitmap))
            {
                graphics.CopyFromScreen(bounds.X, bounds.Y, 0, 0, bitmap.Size);
                bitmap.Save(args[1], ImageFormat.Png);
            }
            Console.WriteLine(bounds.Width + "x" + bounds.Height);
            return 0;
        }
        if (args.Length >= 3 && args[0] == "window")
        {
            int pid = int.Parse(args[1]);
            string action = args[2];
            IntPtr handle = args.Length >= 4 && args[3] != "0" ? new IntPtr(long.Parse(args[3])) : IntPtr.Zero;
            if (handle == IntPtr.Zero) handle = FindMainWindow(pid);
            if (handle == IntPtr.Zero) { Console.WriteLine("unknown"); return 0; }
            if (action == "hide") { ShowWindow(handle, 0); Console.WriteLine(handle.ToInt64()); return 0; }
            if (action == "show") { ShowWindow(handle, IsZoomed(handle) ? 3 : 9); SetForegroundWindow(handle); }
            Console.WriteLine(IsWindowVisible(handle) ? "true" : "false");
            return 0;
        }
        return 2;
    }
}
`;

/** Every candidate heartbeat location, so one denied path cannot hide a successful load. */
function heartbeatPaths() {
	const paths = [HEARTBEAT];
	try {
		paths.push(join(homedir(), ".dsh", "dsh-screenshot-host.json"));
	} catch (error) {
		/* no home directory: keep the plugin-local path only */
	}
	paths.push(join(tmpdir(), "dsh-screenshot-host.json"));
	return paths;
}

/** Record that the host half is live (best-effort; never breaks activation). */
function writeHeartbeat() {
	const payload = JSON.stringify({
		loadedAt: new Date().toISOString(),
		pid: process.pid,
		platform: process.platform,
		native: capabilities().native,
		hide: hideSupported(),
		engine: capabilities().engine ?? null
	}, null, 2) + "\n";
	const failures = [];
	for (const path of heartbeatPaths()) {
		try {
			writeFileSync(path, payload, "utf8");
		} catch (error) {
			failures.push(path + ": " + (error instanceof Error ? error.message : String(error)));
		}
	}
	if (failures.length > 0) console.error("[dsh-screenshot] heartbeat failures:", failures.join(" | "));
	console.error("[dsh-screenshot] host half activated: pid=" + String(process.pid));
}

/** Every csc.exe under %SystemRoot% that exists on this machine, 64-bit first. */
function cscCandidates() {
	const root = process.env.SystemRoot ?? process.env.windir;
	const list = [];
	if (root !== undefined && root !== "") list.push(join(root, CSC_RELATIVE), join(root, CSC_RELATIVE32));
	return list.filter((candidate) => existsSync(candidate));
}

/** Per-user cache directory of the helper, keyed by its source so an update rebuilds cleanly. */
function helperCacheDir() {
	const digest = createHash("sha256").update(NATIVE_HELPER_SOURCE).digest("hex").slice(0, 12);
	const base = process.env.LOCALAPPDATA;
	if (typeof base === "string" && base !== "") return join(base, "dsh-screenshot", digest);
	return join(homedir(), ".dsh-screenshot", digest);
}

/** Compile the helper with the .NET Framework compiler into `dir`; resolves with the executable path. */
async function compileNativeHelper(dir) {
	const csc = cscCandidates()[0];
	if (csc === undefined) throw new Error("csc.exe not found under %SystemRoot%\\Microsoft.NET\\Framework*\\v4.0.30319");
	await mkdir(dir, { recursive: true });
	const source = join(dir, "capture.cs");
	const exe = join(dir, NATIVE_HELPER_NAME);
	await writeFile(source, NATIVE_HELPER_SOURCE, "utf8");
	await new Promise((resolve, reject) => {
		execFile(csc, ["/nologo", "/target:exe", "/optimize+", "/out:" + exe, "/r:System.Drawing.dll", "/r:System.Windows.Forms.dll", source], { timeout: HELPER_COMPILE_TIMEOUT_MS, windowsHide: true, encoding: "utf8" }, (error, stdout, stderr) => {
			if (error !== null && error !== undefined) {
				const detail = typeof stderr === "string" && stderr.trim() !== "" ? stderr.trim() : error.message;
				reject(new Error("csc failed: " + detail));
				return;
			}
			resolve();
		});
	});
	if (!existsSync(exe)) throw new Error("csc produced no executable at " + exe);
	return exe;
}

/**
 * Resolve the compiled helper, compiling it on first use; concurrent callers share one build.
 * Resolves null when this Windows has no csc.exe, so the PowerShell path serves instead.
 */
function ensureNativeHelper() {
	if (nativeHelper.status === "ready") return Promise.resolve(nativeHelper.path);
	if (nativeHelper.status === "failed") return Promise.resolve(null);
	if (nativeHelper.promise !== null) return nativeHelper.promise;
	const dir = helperCacheDir();
	const exe = join(dir, NATIVE_HELPER_NAME);
	nativeHelper.promise = (async () => {
		try {
			if (!existsSync(exe)) await compileNativeHelper(dir);
			nativeHelper.status = "ready";
			nativeHelper.path = exe;
			return exe;
		} catch (error) {
			console.error("[dsh-screenshot] native helper unavailable, using PowerShell:", error instanceof Error ? error.message : String(error));
			nativeHelper.status = "failed";
			nativeHelper.path = null;
			return null;
		} finally {
			nativeHelper.promise = null;
		}
	})();
	return nativeHelper.promise;
}

/** The helper once compiled, or null; the capability probe reads this without building. */
function nativeHelperPath() {
	return nativeHelper.status === "ready" ? nativeHelper.path : null;
}

/** A helper that failed at run time is dropped (and its cache removed) so later calls use PowerShell. */
async function markNativeHelperFailed(reason) {
	console.error("[dsh-screenshot] native helper failed, falling back to PowerShell:", reason instanceof Error ? reason.message : String(reason));
	const exe = nativeHelper.path;
	nativeHelper.status = "failed";
	nativeHelper.path = null;
	if (typeof exe === "string") await rm(exe, { force: true }).catch(() => {});
}

/** Run the compiled helper; resolves with its stdout, rejects on a spawn error or non-zero exit. */
function runNativeHelper(args, timeoutMs) {
	return new Promise((resolve, reject) => {
		execFile(nativeHelper.path, args, { timeout: timeoutMs, windowsHide: true, encoding: "utf8" }, (error, stdout) => {
			if (error !== null && error !== undefined) {
				reject(error);
				return;
			}
			resolve(typeof stdout === "string" ? stdout : "");
		});
	});
}

/** The Windows PowerShell executable, preferring the one under %SystemRoot%. */
function windowsPowerShell() {
	const root = process.env.SystemRoot ?? process.env.windir;
	if (root !== undefined && root !== "") {
		const absolute = join(root, POWERSHELL_RELATIVE);
		if (existsSync(absolute)) return absolute;
	}
	return "powershell.exe";
}

/**
 * Capabilities for one platform. Pure: the probe is injected so tests can describe
 * Windows, macOS, and Linux without touching the running host.
 * @param platform - Node platform string.
 * @param probe - existence check, the PowerShell resolver, and the compiled-helper path (win32 only).
 * @returns native/hide flags, the capture mode, and the tool that would run.
 */
function platformCapabilities(platform, probe = { exists: existsSync, powerShell: windowsPowerShell, helper: nativeHelperPath }) {
	if (platform === "darwin") {
		const native = probe.exists(SCREENCAPTURE);
		return { native, hide: probe.exists(OSASCRIPT), mode: native ? MODE_INTERACTIVE : null, tool: SCREENCAPTURE };
	}
	if (platform === "win32") {
		const powerShell = probe.powerShell();
		const helper = typeof probe.helper === "function" ? probe.helper() : null;
		const tool = helper ?? powerShell;
		const native = tool !== null;
		return { native, hide: native, mode: native ? MODE_FULLSCREEN : null, tool, engine: helper !== null ? "native" : powerShell !== null ? "powershell" : null };
	}
	return { native: false, hide: false, mode: null, tool: null };
}

/** Capabilities of the running host. */
function capabilities() {
	return platformCapabilities(process.platform);
}

/** Whether the native capture route can run on this host. */
function nativeAvailable() {
	return capabilities().native;
}

/** Whether window hiding can be attempted on this host. */
function hideSupported() {
	return capabilities().hide;
}

/** Run the interactive capture into one file; resolves when the child exits. */
function runScreencapture(file) {
	return new Promise((resolve, reject) => {
		execFile(SCREENCAPTURE, [...CAPTURE_ARGS, file], { timeout: CAPTURE_TIMEOUT_MS }, (error) => {
			if (error !== null && error !== undefined) {
				reject(error);
				return;
			}
			resolve();
		});
	});
}

/** Run one osascript invocation and return its stdout. */
function runOsascript(args, timeoutMs = VISIBILITY_TIMEOUT_MS) {
	return new Promise((resolve, reject) => {
		execFile(OSASCRIPT, args, { timeout: timeoutMs, encoding: "utf8" }, (error, stdout) => {
			if (error !== null && error !== undefined) {
				reject(error);
				return;
			}
			resolve(typeof stdout === "string" ? stdout : "");
		});
	});
}

/** Resolve a value after the given delay. */
function delay(ms) {
	return new Promise((resolve) => {
		setTimeout(resolve, ms);
	});
}

/**
 * Write one helper script into the per-capture temp directory and return its path.
 * A `.ps1` gets a UTF-8 BOM: Windows PowerShell 5.1 decodes a BOM-less script
 * with the ANSI code page (GBK on a Chinese system), so any non-ASCII byte would
 * be misread. Both scripts are ASCII today; the BOM keeps that a non-issue.
 */
async function writeScript(dir, name, text) {
	const path = join(dir, name);
	const body = name.toLowerCase().endsWith(".ps1") ? "\uFEFF" + text : text;
	await writeFile(path, body, "utf8");
	return path;
}

/** Run one PowerShell script file and resolve with its stdout. */
function runPowerShellFile(scriptPath, args, timeoutMs) {
	return new Promise((resolve, reject) => {
		execFile(windowsPowerShell(), [...POWERSHELL_ARGS, scriptPath, ...args], { timeout: timeoutMs, windowsHide: true, encoding: "utf8" }, (error, stdout) => {
			if (error !== null && error !== undefined) {
				reject(error);
				return;
			}
			resolve(typeof stdout === "string" ? stdout : "");
		});
	});
}

/**
 * Capture the whole virtual desktop into one PNG file (Windows): the native helper when it
 * is available (about a second), otherwise a fresh Windows PowerShell (several seconds).
 */
async function captureWindowsDesktop(file, dir) {
	const helper = await Promise.race([ensureNativeHelper(), delay(HELPER_WAIT_MS).then(() => null)]);
	if (helper !== null) {
		try {
			await runNativeHelper(["capture", file], NATIVE_CAPTURE_TIMEOUT_MS);
			return;
		} catch (error) {
			await markNativeHelperFailed(error);
		}
	}
	const script = await writeScript(dir, "capture.ps1", WINDOWS_CAPTURE_SCRIPT);
	await runPowerShellFile(script, ["-Out", file], CAPTURE_TIMEOUT_MS);
}

/**
 * Run one window-visibility action against the owning application pid (Windows) and
 * return the helper's or script's stdout, which share one format.
 * @param dir - per-call temp directory that receives the fallback PowerShell script.
 * @param action - hide, show, or query.
 * @param extraArgs - PowerShell-style extra arguments; `-WindowHandle <h>` maps to the helper's handle argument.
 */
async function runWindowsVisibility(dir, action, extraArgs = []) {
	const pid = String(applicationPid());
	if (nativeHelper.status === "ready") {
		const handleArgs = extraArgs.length >= 2 && extraArgs[0] === "-WindowHandle" ? [extraArgs[1]] : [];
		try {
			const stdout = await runNativeHelper(["window", pid, action, ...handleArgs], NATIVE_VISIBILITY_TIMEOUT_MS);
			return typeof stdout === "string" ? stdout : "";
		} catch (error) {
			await markNativeHelperFailed(error);
		}
	}
	const script = await writeScript(dir, "window.ps1", WINDOWS_VISIBILITY_SCRIPT);
	const stdout = await runPowerShellFile(script, ["-AppPid", pid, "-Action", action, ...extraArgs], VISIBILITY_TIMEOUT_MS);
	return typeof stdout === "string" ? stdout : "";
}

/** Parse the HWND printed by the hide action; null for anything else ("unknown"). */
function parseWindowHandle(text) {
	const value = Number(String(text).trim());
	return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * PID of the desktop application process that owns the window.
 * The host runs as that application's child, so the parent pid is the window owner.
 * @returns the pid, or 0 when it cannot be determined.
 */
function applicationPid() {
	const pid = process.ppid;
	return typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0 ? pid : 0;
}

/**
 * System Events target naming the application process.
 * @param pid - window-owner pid; 0 falls back to the bundle's process name.
 * @returns one AppleScript object reference.
 */
function systemEventsTarget(pid = applicationPid()) {
	return pid > 0 ? `first process whose unix id is ${String(pid)}` : `process "DeepSeek Harness"`;
}

/**
 * Parse one AppleScript boolean result.
 * @param text - stdout of a `get visible of ...` query.
 * @returns true/false, or undefined for anything else.
 */
function parseVisibility(text) {
	const normalized = String(text).trim().toLowerCase();
	if (normalized === "true") return true;
	if (normalized === "false") return false;
	return undefined;
}

/** Read the application's current visibility, or undefined when it cannot be read. */
async function readApplicationVisible() {
	try {
		const stdout = await runOsascript(["-e", `tell application "System Events" to get visible of ${systemEventsTarget()}`]);
		return parseVisibility(stdout);
	} catch (error) {
		return undefined;
	}
}

/** Hide the application through AppKit (no Automation consent needed). */
async function hideViaAppKit() {
	const pid = applicationPid();
	if (pid === 0) throw new Error("cannot resolve the application pid for AppKit hiding");
	const script = `ObjC.import("AppKit"); const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${String(pid)}); if (app && !app.isNil()) app.hide;`;
	await runOsascript(["-l", "JavaScript", "-e", script]);
}

/** Show and activate the application through AppKit. */
async function showViaAppKit() {
	const pid = applicationPid();
	if (pid === 0) throw new Error("cannot resolve the application pid for AppKit activation");
	const script = `ObjC.import("AppKit"); const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${String(pid)}); if (app && !app.isNil()) { app.unhide; app.activateWithOptions(0); }`;
	await runOsascript(["-l", "JavaScript", "-e", script]);
}

/** Hide the application through user32 (Windows). */
async function hideApplicationWindows() {
	const dir = await mkdtemp(join(tmpdir(), "dsh-screenshot-"));
	try {
		try {
			const handle = parseWindowHandle(await runWindowsVisibility(dir, "hide"));
			if (handle === null) return false;
			hiddenWindowHandle = handle;
		} catch (error) {
			if (error !== null && error !== undefined && error.code === "ENOENT") return false;
			// A timeout or pipe failure can arrive after ShowWindow already ran:
			// report "possibly hidden" so the caller still runs the restore path.
			return true;
		}
		try {
			// Query the same handle: once the main window is hidden, FindMainWindow
			// could pick another (still visible) window of the same process.
			return parseVisibility(await runWindowsVisibility(dir, "query", ["-WindowHandle", String(hiddenWindowHandle)])) !== true;
		} catch (error) {
			/* the hide was issued; assume it took so the finally block still restores the window */
			return true;
		}
	} finally {
		await rm(dir, { recursive: true, force: true }).catch(() => {});
	}
}

/** Restore and focus the application through user32 (Windows). */
async function showApplicationWindows() {
	const dir = await mkdtemp(join(tmpdir(), "dsh-screenshot-"));
	try {
		for (let attempt = 0; attempt < SHOW_ATTEMPTS; attempt += 1) {
			const handleArgs = attempt === 0 && hiddenWindowHandle !== null ? ["-WindowHandle", String(hiddenWindowHandle)] : [];
			try {
				await runWindowsVisibility(dir, "show", handleArgs);
			} catch (error) {
				/* fall through to the visibility query */
			}
			try {
				if (parseVisibility(await runWindowsVisibility(dir, "query", handleArgs)) === true) {
					hiddenWindowHandle = null;
					return true;
				}
			} catch (error) {
				/* retry */
			}
			await delay(200);
		}
		return false;
	} finally {
		await rm(dir, { recursive: true, force: true }).catch(() => {});
	}
}

/**
 * Hide the desktop application so it cannot appear in the capture.
 * @returns whether the application is hidden afterwards.
 */
async function hideApplication() {
	if (!hideSupported()) return false;
	if (process.platform === "win32") return hideApplicationWindows().catch(() => false);
	try {
		await runOsascript(["-e", `tell application "System Events" to set visible of ${systemEventsTarget()} to false`]);
	} catch (error) {
		/* fall through to the AppKit path */
	}
	if ((await readApplicationVisible()) === false) return true;
	try {
		await hideViaAppKit();
	} catch (error) {
		/* both mechanisms failed; the caller reports it and captures as-is */
	}
	await delay(150);
	return (await readApplicationVisible()) === false;
}

/**
 * Show the desktop application again and bring it forward.
 * @returns whether the application is visible afterwards.
 */
async function showApplication() {
	if (!hideSupported()) return false;
	if (process.platform === "win32") return showApplicationWindows();
	for (let attempt = 0; attempt < SHOW_ATTEMPTS; attempt += 1) {
		try {
			await runOsascript(["-e", `tell application "System Events" to set visible of ${systemEventsTarget()} to true`]);
			await runOsascript(["-e", `tell application "System Events" to set frontmost of ${systemEventsTarget()} to true`]);
		} catch (error) {
			/* fall through to the AppKit path */
		}
		if ((await readApplicationVisible()) === true) return true;
		try {
			await showViaAppKit();
		} catch (error) {
			/* retry */
		}
		await delay(200);
	}
	return (await readApplicationVisible()) === true;
}

/**
 * Capture the desktop and return the PNG bytes.
 * macOS cuts interactively in the system crosshair; Windows captures the whole virtual
 * desktop and lets the browser half crop it with the same overlay.
 * @param options - `hide` hides the application for the duration of the capture.
 * @returns capture outcome: bytes (null when the user cancelled), whether the app was hidden, and whether hiding was requested but failed.
 */
async function captureRegion(options = {}) {
	const wantHide = options.hide === true && hideSupported();
	const dir = await mkdtemp(join(tmpdir(), "dsh-screenshot-"));
	const file = join(dir, "capture.png");
	let hidden = false;
	try {
		if (wantHide) {
			hidden = await hideApplication();
			if (hidden) await delay(HIDE_SETTLE_MS);
		}
		if (process.platform === "win32") await captureWindowsDesktop(file, dir);
		else await runScreencapture(file);
		let bytes = null;
		try {
			const read = await readFile(file);
			bytes = read.byteLength === 0 ? null : read;
		} catch (error) {
			/* the user cancelled: screencapture writes no file */
			bytes = null;
		}
		return { bytes, hidden, hideFailed: wantHide && !hidden };
	} finally {
		if (hidden) await showApplication().catch(() => false);
		await rm(dir, { recursive: true, force: true }).catch(() => {});
	}
}

/** Whether one request may use this route (loopback/app-origin callers only). */
function originAllowed(req) {
	const origin = req.headers.origin;
	if (origin === undefined || origin === null || origin === "") return true;
	if (origin === "dsh-app://app") return true;
	try {
		const url = new URL(origin);
		return url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "::1" || url.hostname === "[::1]";
	} catch (error) {
		return false;
	}
}

/** Send one JSON response. */
function sendJson(res, status, payload) {
	const body = Buffer.from(JSON.stringify(payload), "utf8");
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"content-length": String(body.byteLength),
		"cache-control": "no-store"
	});
	res.end(body);
}

/**
 * Route handler for /dsh-screenshot/*.
 * @param req - incoming request.
 * @param res - response writer owned by this handler.
 */
async function handleRequest(req, res) {
	let parsedUrl = null;
	try {
		parsedUrl = new URL(req.url ?? "/", "http://localhost");
	} catch (error) {
		sendJson(res, 400, { ok: false, error: "malformed request url" });
		return;
	}
	const pathname = parsedUrl.pathname;
	if (!originAllowed(req)) {
		sendJson(res, 403, { ok: false, error: "origin refused" });
		return;
	}
	if (pathname === ROUTE_PREFIX + "/status") {
		const caps = capabilities();
		sendJson(res, 200, {
			ok: true,
			native: caps.native,
			hide: caps.hide,
			platform: process.platform,
			tool: caps.tool,
			mode: caps.mode,
			engine: caps.engine ?? null
		});
		return;
	}
	if (pathname === ROUTE_PREFIX + "/native-region") {
		if (req.method !== "POST") {
			sendJson(res, 405, { ok: false, error: "use POST for the native capture" });
			return;
		}
		if (req.headers[GUARD_HEADER] !== "1") {
			sendJson(res, 400, { ok: false, error: "missing " + GUARD_HEADER + " header" });
			return;
		}
		if (!nativeAvailable()) {
			sendJson(res, 501, { ok: false, error: "native capture is unavailable on " + process.platform });
			return;
		}
		const wantHide = parsedUrl.searchParams.get("hide") === "1" && hideSupported();
		try {
			const outcome = await captureRegion({ hide: wantHide });
			const hiddenHeader = wantHide ? (outcome.hidden ? "ok" : "failed") : "off";
			const modeHeader = MODE_FULLSCREEN === capabilities().mode ? MODE_FULLSCREEN : MODE_INTERACTIVE;
			if (outcome.bytes === null) {
				res.writeHead(204, { "cache-control": "no-store", [HIDDEN_HEADER]: hiddenHeader, MODE_HEADER: modeHeader });
				res.end();
				return;
			}
			res.writeHead(200, {
				"content-type": "image/png",
				"content-length": String(outcome.bytes.byteLength),
				"cache-control": "no-store",
				[HIDDEN_HEADER]: hiddenHeader,
				[MODE_HEADER]: modeHeader
			});
			res.end(outcome.bytes);
			return;
		} catch (error) {
			sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
			return;
		}
	}
	sendJson(res, 404, { ok: false, error: "unknown screenshot route" });
}

/**
 * Host plugin body: heartbeat plus the native capture route.
 * @param ctx - host plugin context.
 */
function apply(ctx) {
	writeHeartbeat();
	if (process.platform === "win32") {
		// Build the native helper now, in the background, so the first capture does not wait
		// for csc; a throwaway visibility query then lets Defender scan the fresh executable.
		void ensureNativeHelper().then((exe) => {
			if (exe === null) return undefined;
			return runNativeHelper(["window", String(applicationPid()), "query"], NATIVE_VISIBILITY_TIMEOUT_MS).catch(() => {});
		});
	}
	ctx.inject(["webServer"], (scope) => {
		const webServer = scope.get("webServer");
		if (webServer === undefined || webServer === null || typeof webServer.register !== "function") return;
		scope.effect(() => {
			try {
				return webServer.register({
					kind: "prefix",
					path: ROUTE_PREFIX,
					handler: (request, response) => handleRequest(request, response)
				});
			} catch (error) {
				/* a hot reload can re-apply while the previous route is still registered */
				console.error("[dsh-screenshot] capture route already registered:", error instanceof Error ? error.message : String(error));
				return () => {};
			}
		}, "dsh-screenshot: native capture route");
	});
}

/** Test-only surface; the host loader reads only `apply`. */
const __testing = {
	handleRequest,
	nativeAvailable,
	hideSupported,
	capabilities,
	platformCapabilities,
	windowsPowerShell,
	hideApplication,
	showApplication,
	readApplicationVisible,
	parseVisibility,
	parseWindowHandle,
	writeScript,
	ensureNativeHelper,
	helperCacheDir,
	cscCandidates,
	nativeHelperPath,
	nativeHelper,
	NATIVE_HELPER_NAME,
	NATIVE_HELPER_SOURCE,
	systemEventsTarget,
	applicationPid,
	originAllowed,
	ROUTE_PREFIX,
	HIDDEN_HEADER,
	MODE_HEADER,
	SCREENCAPTURE,
	WINDOWS_CAPTURE_SCRIPT,
	WINDOWS_VISIBILITY_SCRIPT,
	MODE_INTERACTIVE,
	MODE_FULLSCREEN
};

export { apply, __testing };

"use strict";

const childProcess = require("node:child_process");
const path = require("node:path");
const readline = require("node:readline");
const zlib = require("node:zlib");

const koffiPath = process.env.T3_KOFFI_MODULE_PATH;
if (!koffiPath) {
  process.stderr.write("Missing T3_KOFFI_MODULE_PATH\n");
  process.exit(1);
}

const koffi = require(koffiPath);

const user32 = koffi.load("user32.dll");
const gdi32 = koffi.load("gdi32.dll");
const kernel32 = koffi.load("kernel32.dll");
const advapi32 = koffi.load("advapi32.dll");

let shcore = null;
try {
  shcore = koffi.load("shcore.dll");
} catch {
  shcore = null;
}

let dwmapi = null;
try {
  dwmapi = koffi.load("dwmapi.dll");
} catch {
  dwmapi = null;
}

// Enable Per-Monitor-V2 DPI awareness for this isolated worker process so every coordinate
// (displays, windows, BitBlt, SetCursorPos, SendInput) uses physical virtual-screen pixels.
try {
  const SetProcessDpiAwarenessContext = user32.func(
    "__stdcall",
    "SetProcessDpiAwarenessContext",
    "bool",
    ["intptr_t"],
  );
  // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = (DPI_AWARENESS_CONTEXT)-4
  if (!SetProcessDpiAwarenessContext(-4)) {
    try {
      const SetProcessDPIAware = user32.func("__stdcall", "SetProcessDPIAware", "bool", []);
      SetProcessDPIAware();
    } catch {
      // Ignore fallback error
    }
  }
} catch {
  try {
    const SetProcessDPIAware = user32.func("__stdcall", "SetProcessDPIAware", "bool", []);
    SetProcessDPIAware();
  } catch {
    // Ignore on older environments
  }
}

const RECT = koffi.struct("RECT", {
  left: "long",
  top: "long",
  right: "long",
  bottom: "long",
});

const POINT = koffi.struct("POINT", {
  x: "long",
  y: "long",
});

const MONITORINFOEXW = koffi.struct("MONITORINFOEXW", {
  cbSize: "uint32",
  rcMonitor: RECT,
  rcWork: RECT,
  dwFlags: "uint32",
  szDevice: koffi.array("uint16", 32),
});

const BITMAPINFOHEADER = koffi.struct("BITMAPINFOHEADER", {
  biSize: "uint32",
  biWidth: "long",
  biHeight: "long",
  biPlanes: "uint16",
  biBitCount: "uint16",
  biCompression: "uint32",
  biSizeImage: "uint32",
  biXPelsPerMeter: "long",
  biYPelsPerMeter: "long",
  biClrUsed: "uint32",
  biClrImportant: "uint32",
});

const MOUSEINPUT = koffi.struct("MOUSEINPUT", {
  dx: "long",
  dy: "long",
  mouseData: "uint32",
  dwFlags: "uint32",
  time: "uint32",
  dwExtraInfo: "uintptr_t",
});

const KEYBDINPUT = koffi.struct("KEYBDINPUT", {
  wVk: "uint16",
  wScan: "uint16",
  dwFlags: "uint32",
  time: "uint32",
  dwExtraInfo: "uintptr_t",
});

const HARDWAREINPUT = koffi.struct("HARDWAREINPUT", {
  uMsg: "uint32",
  wParamL: "uint16",
  wParamH: "uint16",
});

const INPUT_UNION = koffi.union("INPUT_UNION", {
  mi: MOUSEINPUT,
  ki: KEYBDINPUT,
  hi: HARDWAREINPUT,
});

const INPUT = koffi.struct("INPUT", {
  type: "uint32",
  u: INPUT_UNION,
});

const MSG = koffi.struct("MSG", {
  hwnd: "void *",
  message: "uint32",
  wParam: "uintptr_t",
  lParam: "intptr_t",
  time: "uint32",
  pt: POINT,
});

const INPUT_SIZE = koffi.sizeof(INPUT);

const MonitorEnumProc = koffi.proto("__stdcall", "MonitorEnumProc", "bool", [
  "void *",
  "void *",
  "void *",
  "intptr_t",
]);

const EnumWindowsProc = koffi.proto("__stdcall", "EnumWindowsProc", "bool", ["void *", "intptr_t"]);

// User32 bindings
const GetSystemMetrics = user32.func("__stdcall", "GetSystemMetrics", "int", ["int"]);
const EnumDisplayMonitors = user32.func("__stdcall", "EnumDisplayMonitors", "bool", [
  "void *",
  "void *",
  koffi.pointer(MonitorEnumProc),
  "intptr_t",
]);
const GetMonitorInfoW = user32.func("__stdcall", "GetMonitorInfoW", "bool", [
  "void *",
  koffi.inout(koffi.pointer(MONITORINFOEXW)),
]);
const GetDC = user32.func("__stdcall", "GetDC", "void *", ["void *"]);
const ReleaseDC = user32.func("__stdcall", "ReleaseDC", "int", ["void *", "void *"]);
const SetCursorPos = user32.func("__stdcall", "SetCursorPos", "bool", ["int", "int"]);
const SendInput = user32.func("__stdcall", "SendInput", "uint32", [
  "uint32",
  koffi.pointer(INPUT),
  "int",
]);
const EnumWindows = user32.func("__stdcall", "EnumWindows", "bool", [
  koffi.pointer(EnumWindowsProc),
  "intptr_t",
]);
const IsWindowVisible = user32.func("__stdcall", "IsWindowVisible", "bool", ["void *"]);
const IsIconic = user32.func("__stdcall", "IsIconic", "bool", ["void *"]);
const GetWindowTextLengthW = user32.func("__stdcall", "GetWindowTextLengthW", "int", ["void *"]);
const GetWindowTextW = user32.func("__stdcall", "GetWindowTextW", "int", [
  "void *",
  koffi.out(koffi.pointer("uint16")),
  "int",
]);
const GetWindowRect = user32.func("__stdcall", "GetWindowRect", "bool", [
  "void *",
  koffi.out(koffi.pointer(RECT)),
]);
const GetForegroundWindow = user32.func("__stdcall", "GetForegroundWindow", "void *", []);
const WindowFromPoint = user32.func("__stdcall", "WindowFromPoint", "void *", [POINT]);
const GetAncestor = user32.func("__stdcall", "GetAncestor", "void *", ["void *", "uint32"]);
const GetWindowThreadProcessId = user32.func("__stdcall", "GetWindowThreadProcessId", "uint32", [
  "void *",
  koffi.out(koffi.pointer("uint32")),
]);
const ShowWindow = user32.func("__stdcall", "ShowWindow", "bool", ["void *", "int"]);
const SetForegroundWindow = user32.func("__stdcall", "SetForegroundWindow", "bool", ["void *"]);
const BringWindowToTop = user32.func("__stdcall", "BringWindowToTop", "bool", ["void *"]);
const AttachThreadInput = user32.func("__stdcall", "AttachThreadInput", "bool", [
  "uint32",
  "uint32",
  "bool",
]);
const RegisterHotKey = user32.func("__stdcall", "RegisterHotKey", "bool", [
  "void *",
  "int",
  "uint32",
  "uint32",
]);
const UnregisterHotKey = user32.func("__stdcall", "UnregisterHotKey", "bool", ["void *", "int"]);
const PeekMessageW = user32.func("__stdcall", "PeekMessageW", "bool", [
  koffi.out(koffi.pointer(MSG)),
  "void *",
  "uint32",
  "uint32",
  "uint32",
]);
const OpenInputDesktop = user32.func("__stdcall", "OpenInputDesktop", "void *", [
  "uint32",
  "bool",
  "uint32",
]);
const CloseDesktop = user32.func("__stdcall", "CloseDesktop", "bool", ["void *"]);
const GetAsyncKeyState = user32.func("__stdcall", "GetAsyncKeyState", "int16", ["int"]);

const CreateWindowExW = user32.func("__stdcall", "CreateWindowExW", "void *", [
  "uint32",
  "str16",
  "str16",
  "uint32",
  "int",
  "int",
  "int",
  "int",
  "intptr_t",
  "void *",
  "void *",
  "void *",
]);
const DestroyWindow = user32.func("__stdcall", "DestroyWindow", "bool", ["void *"]);
const OpenClipboard = user32.func("__stdcall", "OpenClipboard", "bool", ["void *"]);
const CloseClipboard = user32.func("__stdcall", "CloseClipboard", "bool", []);
const EmptyClipboard = user32.func("__stdcall", "EmptyClipboard", "bool", []);
const EnumClipboardFormats = user32.func("__stdcall", "EnumClipboardFormats", "uint32", ["uint32"]);
const GetClipboardData = user32.func("__stdcall", "GetClipboardData", "void *", ["uint32"]);
const SetClipboardData = user32.func("__stdcall", "SetClipboardData", "void *", [
  "uint32",
  "void *",
]);
const GetClipboardSequenceNumber = user32.func(
  "__stdcall",
  "GetClipboardSequenceNumber",
  "uint32",
  [],
);
const RegisterClipboardFormatW = user32.func("__stdcall", "RegisterClipboardFormatW", "uint32", [
  "str16",
]);
const GlobalAlloc = kernel32.func("__stdcall", "GlobalAlloc", "void *", ["uint32", "size_t"]);
const GlobalFree = kernel32.func("__stdcall", "GlobalFree", "void *", ["void *"]);
const GlobalSize = kernel32.func("__stdcall", "GlobalSize", "size_t", ["void *"]);
const GlobalLock = kernel32.func("__stdcall", "GlobalLock", "void *", ["void *"]);
const GlobalUnlock = kernel32.func("__stdcall", "GlobalUnlock", "bool", ["void *"]);
const ReadMemory = kernel32.func("__stdcall", "RtlMoveMemory", "void", [
  koffi.out(koffi.pointer("uint8")),
  "void *",
  "size_t",
]);
const WriteMemory = kernel32.func("__stdcall", "RtlMoveMemory", "void", [
  "void *",
  koffi.pointer("uint8"),
  "size_t",
]);

// Gdi32 bindings
const CreateCompatibleDC = gdi32.func("__stdcall", "CreateCompatibleDC", "void *", ["void *"]);
const DeleteDC = gdi32.func("__stdcall", "DeleteDC", "bool", ["void *"]);
const CreateCompatibleBitmap = gdi32.func("__stdcall", "CreateCompatibleBitmap", "void *", [
  "void *",
  "int",
  "int",
]);
const SelectObject = gdi32.func("__stdcall", "SelectObject", "void *", ["void *", "void *"]);
const DeleteObject = gdi32.func("__stdcall", "DeleteObject", "bool", ["void *"]);
const BitBlt = gdi32.func("__stdcall", "BitBlt", "bool", [
  "void *",
  "int",
  "int",
  "int",
  "int",
  "void *",
  "int",
  "int",
  "uint32",
]);
const GetDIBits = gdi32.func("__stdcall", "GetDIBits", "int", [
  "void *",
  "void *",
  "uint32",
  "uint32",
  koffi.out(koffi.pointer("uint8")),
  koffi.inout(koffi.pointer(BITMAPINFOHEADER)),
  "uint32",
]);

// Kernel32 & Advapi32 bindings
const GetCurrentThreadId = kernel32.func("__stdcall", "GetCurrentThreadId", "uint32", []);
const GetCurrentProcess = kernel32.func("__stdcall", "GetCurrentProcess", "void *", []);
const OpenProcess = kernel32.func("__stdcall", "OpenProcess", "void *", [
  "uint32",
  "bool",
  "uint32",
]);
const CloseHandle = kernel32.func("__stdcall", "CloseHandle", "bool", ["void *"]);
const GetLastError = kernel32.func("__stdcall", "GetLastError", "uint32", []);
const QueryFullProcessImageNameW = kernel32.func(
  "__stdcall",
  "QueryFullProcessImageNameW",
  "bool",
  ["void *", "uint32", koffi.out(koffi.pointer("uint16")), koffi.inout(koffi.pointer("uint32"))],
);
const OpenProcessToken = advapi32.func("__stdcall", "OpenProcessToken", "bool", [
  "void *",
  "uint32",
  koffi.out(koffi.pointer("void *")),
]);
const GetTokenInformation = advapi32.func("__stdcall", "GetTokenInformation", "bool", [
  "void *",
  "int",
  koffi.out(koffi.pointer("uint8")),
  "uint32",
  koffi.out(koffi.pointer("uint32")),
]);

const GetDpiForMonitor = shcore
  ? shcore.func("__stdcall", "GetDpiForMonitor", "int32", [
      "void *",
      "int",
      koffi.out(koffi.pointer("uint32")),
      koffi.out(koffi.pointer("uint32")),
    ])
  : null;

const DwmGetWindowAttribute = dwmapi
  ? dwmapi.func("__stdcall", "DwmGetWindowAttribute", "int32", [
      "void *",
      "uint32",
      koffi.out(koffi.pointer("uint32")),
      "uint32",
    ])
  : null;

// Constants
const SM_XVIRTUALSCREEN = 76;
const SM_YVIRTUALSCREEN = 77;
const SM_CXVIRTUALSCREEN = 78;
const SM_CYVIRTUALSCREEN = 79;
const MONITORINFOF_PRIMARY = 1;
const MDT_EFFECTIVE_DPI = 0;
const SRCCOPY = 0x00cc0020;
const CAPTUREBLT = 0x40000000;
const DIB_RGB_COLORS = 0;
const BI_RGB = 0;
const INPUT_MOUSE = 0;
const INPUT_KEYBOARD = 1;
const MOUSEEVENTF_MOVE = 0x0001;
const MOUSEEVENTF_LEFTDOWN = 0x0002;
const MOUSEEVENTF_LEFTUP = 0x0004;
const MOUSEEVENTF_RIGHTDOWN = 0x0008;
const MOUSEEVENTF_RIGHTUP = 0x0010;
const MOUSEEVENTF_MIDDLEDOWN = 0x0020;
const MOUSEEVENTF_MIDDLEUP = 0x0040;
const MOUSEEVENTF_WHEEL = 0x0800;
const MOUSEEVENTF_HWHEEL = 0x1000;
const WHEEL_DELTA = 120;
const KEYEVENTF_EXTENDEDKEY = 0x0001;
const KEYEVENTF_KEYUP = 0x0002;
const KEYEVENTF_UNICODE = 0x0004;
const GA_ROOT = 2;
const SW_RESTORE = 9;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const TOKEN_QUERY = 0x0008;
const TokenElevation = 20;
const ERROR_ACCESS_DENIED = 5;
const DWMWA_CLOAKED = 14;
const DESKTOP_READOBJECTS = 0x0001;
const WM_HOTKEY = 0x0312;
const PM_REMOVE = 0x0001;
const PM_NOREMOVE = 0x0000;
const MOD_ALT = 0x0001;
const MOD_CONTROL = 0x0002;
const MOD_SHIFT = 0x0004;
const MOD_WIN = 0x0008;
const MOD_NOREPEAT = 0x4000;
const HOTKEY_ID = 0x5033;
const FOCUS_WAIT_MS = 500;
const MIN_TYPE_DELAY_MS = 10;
// Time the target gets to read the clipboard before the previous contents come back.
const PASTE_SETTLE_MS = 500;
const CF_UNICODETEXT = 13;
// Handle-based formats cannot be copied as memory; Windows rebuilds bitmaps from the DIB.
const UNCOPYABLE_CLIPBOARD_FORMATS = new Set([2, 3, 9, 14, 0x80, 0x82, 0x83, 0x8e]);
const GMEM_MOVEABLE = 0x0002;
const HWND_MESSAGE = -3;

const ELEVATED_SYSTEM_EXES = new Set(["consent.exe", "credentialuibroker.exe"]);

const VK_MAP = {
  backspace: 0x08,
  tab: 0x09,
  enter: 0x0d,
  return: 0x0d,
  shift: 0x10,
  lshift: 0xa0,
  rshift: 0xa1,
  ctrl: 0x11,
  control: 0x11,
  lctrl: 0xa2,
  rctrl: 0xa3,
  alt: 0x12,
  menu: 0x12,
  lalt: 0xa4,
  ralt: 0xa5,
  pause: 0x13,
  capslock: 0x14,
  esc: 0x1b,
  escape: 0x1b,
  space: 0x20,
  pageup: 0x21,
  pgup: 0x21,
  pagedown: 0x22,
  pgdn: 0x22,
  end: 0x23,
  home: 0x24,
  left: 0x25,
  arrowleft: 0x25,
  up: 0x26,
  arrowup: 0x26,
  right: 0x27,
  arrowright: 0x27,
  down: 0x28,
  arrowdown: 0x28,
  printscreen: 0x2c,
  insert: 0x2d,
  ins: 0x2d,
  delete: 0x2e,
  del: 0x2e,
  win: 0x5b,
  meta: 0x5b,
  super: 0x5b,
  cmd: 0x5b,
  command: 0x5b,
  lwin: 0x5b,
  rwin: 0x5c,
  f1: 0x70,
  f2: 0x71,
  f3: 0x72,
  f4: 0x73,
  f5: 0x74,
  f6: 0x75,
  f7: 0x76,
  f8: 0x77,
  f9: 0x78,
  f10: 0x79,
  f11: 0x7a,
  f12: 0x7b,
  f13: 0x7c,
  f14: 0x7d,
  f15: 0x7e,
  f16: 0x7f,
  f17: 0x80,
  f18: 0x81,
  f19: 0x82,
  f20: 0x83,
  f21: 0x84,
  f22: 0x85,
  f23: 0x86,
  f24: 0x87,
  ";": 0xba,
  semicolon: 0xba,
  "=": 0xbb,
  equal: 0xbb,
  plus: 0xbb,
  ",": 0xbc,
  comma: 0xbc,
  "-": 0xbd,
  minus: 0xbd,
  ".": 0xbe,
  period: 0xbe,
  "/": 0xbf,
  slash: 0xbf,
  "`": 0xc0,
  backquote: 0xc0,
  "[": 0xdb,
  bracketleft: 0xdb,
  "\\": 0xdc,
  backslash: 0xdc,
  "]": 0xdd,
  bracketright: 0xdd,
  "'": 0xde,
  quote: 0xde,
};

const EXTENDED_VKS = new Set([
  0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2d, 0x2e, 0x5b, 0x5c, 0xa3, 0xa5,
]);

// State tracked for safe release & emergency stop
const heldKeys = new Set();
const heldMouseButtons = new Set();
const hwndMap = new Map();
let abortGeneration = 0;
let registeredHotkeyConfig = null;
let hotkeyRegistered = false;
let hotkeyPollTimer = null;

function isCurrentProcessElevated() {
  const tokenOut = [null];
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, tokenOut) || !tokenOut[0]) {
    return false;
  }
  const hToken = tokenOut[0];
  try {
    const buf = Buffer.alloc(4);
    const retLen = [0];
    if (!GetTokenInformation(hToken, TokenElevation, buf, 4, retLen)) {
      return false;
    }
    return buf.readUInt32LE(0) !== 0;
  } finally {
    CloseHandle(hToken);
  }
}

const selfElevated = isCurrentProcessElevated();

function writeMessage(payload) {
  process.stdout.write(JSON.stringify(payload) + "\n");
}

function resolveVk(keyName) {
  const normalized = String(keyName).trim().toLowerCase();
  if (Object.hasOwn(VK_MAP, normalized)) {
    return VK_MAP[normalized];
  }
  if (normalized.length === 1) {
    const code = normalized.charCodeAt(0);
    if (code >= 0x61 && code <= 0x7a) return code - 0x20; // a-z -> 0x41-0x5A
    if (code >= 0x30 && code <= 0x39) return code; // 0-9 -> 0x30-0x39
  }
  throw makeWorkerError("invalid_input", `Unsupported key name: "${keyName}"`);
}

function makeWorkerError(code, reason) {
  const err = new Error(reason);
  err.computerUseCode = code;
  return err;
}

function sendInputs(items) {
  if (items.length === 0) return;
  const sent = SendInput(items.length, items, INPUT_SIZE);
  if (sent === 0) {
    const lastErr = GetLastError();
    throw makeWorkerError(
      lastErr === ERROR_ACCESS_DENIED ? "elevated_window" : "driver_error",
      lastErr === ERROR_ACCESS_DENIED
        ? "Windows UIPI blocked input to an elevated window. Par3 does not bypass UAC."
        : `SendInput failed (Win32 error ${lastErr}).`,
    );
  }
}

function mouseFlagsForButton(button) {
  if (button === "right") return { down: MOUSEEVENTF_RIGHTDOWN, up: MOUSEEVENTF_RIGHTUP };
  if (button === "middle") return { down: MOUSEEVENTF_MIDDLEDOWN, up: MOUSEEVENTF_MIDDLEUP };
  return { down: MOUSEEVENTF_LEFTDOWN, up: MOUSEEVENTF_LEFTUP };
}

function releaseAllInput() {
  const items = [];
  for (const button of Array.from(heldMouseButtons).reverse()) {
    const { up } = mouseFlagsForButton(button);
    items.push({
      type: INPUT_MOUSE,
      u: { mi: { dx: 0, dy: 0, mouseData: 0, dwFlags: up, time: 0, dwExtraInfo: 0 } },
    });
  }
  heldMouseButtons.clear();

  for (const vk of Array.from(heldKeys).reverse()) {
    const flags = KEYEVENTF_KEYUP | (EXTENDED_VKS.has(vk) ? KEYEVENTF_EXTENDEDKEY : 0);
    items.push({
      type: INPUT_KEYBOARD,
      u: { ki: { wVk: vk, wScan: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
    });
  }
  heldKeys.clear();

  if (items.length > 0) {
    try {
      SendInput(items.length, items, INPUT_SIZE);
    } catch {
      // Best-effort input release during shutdown/stop
    }
  }
}

function parseShortcut(shortcut) {
  if (!shortcut || !String(shortcut).trim()) return null;
  const parts = String(shortcut)
    .split("+")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  let mods = 0;
  let vk = null;
  for (const part of parts) {
    if (
      part === "ctrl" ||
      part === "control" ||
      part === "commandorcontrol" ||
      part === "cmdorctrl"
    ) {
      mods |= MOD_CONTROL;
    } else if (part === "alt" || part === "option") {
      mods |= MOD_ALT;
    } else if (part === "shift") {
      mods |= MOD_SHIFT;
    } else if (part === "win" || part === "meta" || part === "super" || part === "cmd") {
      mods |= MOD_WIN;
    } else {
      vk = resolveVk(part);
    }
  }
  if (vk === null) return null;
  return { mods, vk, label: shortcut };
}

function triggerHotkeyEmergencyStop(reason) {
  abortGeneration += 1;
  releaseAllInput();
  writeMessage({ event: "emergency_stop", reason });
}

function pollHotkeyMessages() {
  if (!hotkeyRegistered) return;
  const msg = { hwnd: null, message: 0, wParam: 0, lParam: 0, time: 0, pt: { x: 0, y: 0 } };
  while (PeekMessageW(msg, null, WM_HOTKEY, WM_HOTKEY, PM_REMOVE)) {
    if (Number(msg.wParam) === HOTKEY_ID) {
      triggerHotkeyEmergencyStop(
        `Global emergency-stop hotkey (${registeredHotkeyConfig?.label ?? "hotkey"}) pressed.`,
      );
    }
  }
}

function isHotkeyCurrentlyPressed() {
  if (!registeredHotkeyConfig) return false;
  const { mods, vk } = registeredHotkeyConfig;
  if ((mods & MOD_CONTROL) !== 0 && (GetAsyncKeyState(0x11) & 0x8000) === 0) return false;
  if ((mods & MOD_ALT) !== 0 && (GetAsyncKeyState(0x12) & 0x8000) === 0) return false;
  if ((mods & MOD_SHIFT) !== 0 && (GetAsyncKeyState(0x10) & 0x8000) === 0) return false;
  if (
    (mods & MOD_WIN) !== 0 &&
    ((GetAsyncKeyState(0x5b) | GetAsyncKeyState(0x5c)) & 0x8000) === 0
  ) {
    return false;
  }
  return (GetAsyncKeyState(vk) & 0x8000) !== 0;
}

function registerEmergencyStopHotkey(shortcut) {
  if (hotkeyRegistered) {
    try {
      UnregisterHotKey(null, HOTKEY_ID);
    } catch {
      // ignore
    }
    hotkeyRegistered = false;
  }
  if (hotkeyPollTimer) {
    clearInterval(hotkeyPollTimer);
    hotkeyPollTimer = null;
  }
  registeredHotkeyConfig = null;

  if (!shortcut) {
    return { registered: false };
  }
  const parsed = parseShortcut(shortcut);
  if (!parsed) {
    return { registered: false };
  }
  registeredHotkeyConfig = parsed;
  const ok = RegisterHotKey(null, HOTKEY_ID, parsed.mods | MOD_NOREPEAT, parsed.vk);
  hotkeyRegistered = Boolean(ok);
  if (hotkeyRegistered) {
    hotkeyPollTimer = setInterval(pollHotkeyMessages, 25);
    hotkeyPollTimer.unref();
  }
  return { registered: hotkeyRegistered };
}

function checkAborted(startGen) {
  pollHotkeyMessages();
  if (abortGeneration !== startGen || isHotkeyCurrentlyPressed()) {
    if (abortGeneration === startGen) {
      triggerHotkeyEmergencyStop(
        `Global emergency-stop hotkey (${registeredHotkeyConfig?.label ?? "hotkey"}) pressed.`,
      );
    }
    throw makeWorkerError("emergency_stopped", "Action stopped by emergency stop.");
  }
}

function sleepAbortable(ms, startGen) {
  if (ms <= 0) {
    checkAborted(startGen);
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + ms;
    const step = () => {
      try {
        checkAborted(startGen);
      } catch (err) {
        reject(err);
        return;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        resolve();
        return;
      }
      setTimeout(step, Math.min(20, remaining));
    };
    setTimeout(step, Math.min(20, ms));
  });
}

function decodeUtf16Array(arr) {
  let end = arr.length;
  for (let i = 0; i < arr.length; i++) {
    if (arr[i] === 0) {
      end = i;
      break;
    }
  }
  const buf = Buffer.alloc(end * 2);
  for (let i = 0; i < end; i++) {
    buf.writeUInt16LE(arr[i], i * 2);
  }
  return buf.toString("utf16le");
}

function readWindowTitle(hwnd) {
  const len = GetWindowTextLengthW(hwnd);
  if (len <= 0) return "";
  const buf = Buffer.alloc((len + 1) * 2);
  const copied = GetWindowTextW(hwnd, buf, len + 1);
  return copied > 0 ? buf.toString("utf16le", 0, copied * 2) : "";
}

function inspectProcess(pid) {
  if (pid === 0) {
    return { executablePath: null, executableName: "", elevated: false };
  }
  if (pid === process.pid) {
    return {
      executablePath: process.execPath,
      executableName: path.basename(process.execPath),
      elevated: selfElevated,
    };
  }
  const hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
  if (!hProc) {
    const err = GetLastError();
    return {
      executablePath: null,
      executableName: "",
      elevated: !selfElevated && err === ERROR_ACCESS_DENIED,
    };
  }
  try {
    const pathBuf = Buffer.alloc(1024 * 2);
    const sizeOut = [1024];
    let executablePath = null;
    if (QueryFullProcessImageNameW(hProc, 0, pathBuf, sizeOut) && sizeOut[0] > 0) {
      executablePath = pathBuf.toString("utf16le", 0, sizeOut[0] * 2);
    }
    const executableName = executablePath ? path.basename(executablePath) : "";
    let elevated = ELEVATED_SYSTEM_EXES.has(executableName.toLowerCase());
    if (!elevated) {
      const tokenOut = [null];
      if (OpenProcessToken(hProc, TOKEN_QUERY, tokenOut) && tokenOut[0]) {
        const hToken = tokenOut[0];
        try {
          const elevBuf = Buffer.alloc(4);
          const retLen = [0];
          if (GetTokenInformation(hToken, TokenElevation, elevBuf, 4, retLen)) {
            elevated = elevBuf.readUInt32LE(0) !== 0;
          }
        } finally {
          CloseHandle(hToken);
        }
      } else if (!selfElevated && GetLastError() === ERROR_ACCESS_DENIED) {
        elevated = true;
      }
    }
    return { executablePath, executableName, elevated };
  } finally {
    CloseHandle(hProc);
  }
}

function hwndKey(hwnd) {
  if (!hwnd) return null;
  const addr = koffi.address(hwnd);
  return typeof addr === "bigint" ? addr.toString(10) : String(addr);
}

function describeWindow(hwnd, foregroundId) {
  if (!hwnd) return null;
  const id = hwndKey(hwnd);
  if (!id || id === "0") return null;
  const rect = { left: 0, top: 0, right: 0, bottom: 0 };
  if (!GetWindowRect(hwnd, rect)) return null;
  const width = Math.max(1, rect.right - rect.left);
  const height = Math.max(1, rect.bottom - rect.top);
  const pidOut = [0];
  GetWindowThreadProcessId(hwnd, pidOut);
  const pid = pidOut[0] >>> 0;
  const proc = inspectProcess(pid);
  const title = readWindowTitle(hwnd);
  const minimized = Boolean(IsIconic(hwnd));
  hwndMap.set(id, hwnd);
  return {
    id,
    title,
    processId: pid,
    executableName: proc.executableName,
    executablePath: proc.executablePath,
    bounds: { x: rect.left, y: rect.top, width, height },
    focused:
      foregroundId !== undefined ? id === foregroundId : id === hwndKey(GetForegroundWindow()),
    minimized,
    elevated: proc.elevated,
  };
}

function assertInteractiveDesktop() {
  const hDesk = OpenInputDesktop(0, false, DESKTOP_READOBJECTS);
  if (!hDesk) {
    throw makeWorkerError(
      "elevated_window",
      "The Windows desktop is currently locked or showing a UAC secure prompt. Par3 does not bypass UAC.",
    );
  }
  CloseDesktop(hDesk);
}

function assertTargetWindowSafe(win) {
  assertInteractiveDesktop();
  if (win && win.elevated && !selfElevated) {
    throw makeWorkerError(
      "elevated_window",
      `Cannot control elevated (Administrator / UAC) window "${win.title || win.executableName || win.id}". Par3 does not bypass UAC or send input to elevated windows.`,
    );
  }
}

function listDisplays() {
  const displays = [];
  let index = 1;
  const cb = koffi.register((hMonitor) => {
    const info = {
      cbSize: koffi.sizeof(MONITORINFOEXW),
      rcMonitor: { left: 0, top: 0, right: 0, bottom: 0 },
      rcWork: { left: 0, top: 0, right: 0, bottom: 0 },
      dwFlags: 0,
      szDevice: new Array(32).fill(0),
    };
    if (GetMonitorInfoW(hMonitor, info)) {
      let scaleFactor = 1;
      if (GetDpiForMonitor) {
        const dpiX = [96];
        const dpiY = [96];
        if (GetDpiForMonitor(hMonitor, MDT_EFFECTIVE_DPI, dpiX, dpiY) === 0 && dpiX[0] > 0) {
          scaleFactor = Math.round((dpiX[0] / 96) * 100) / 100;
        }
      }
      const width = Math.max(1, info.rcMonitor.right - info.rcMonitor.left);
      const height = Math.max(1, info.rcMonitor.bottom - info.rcMonitor.top);
      const workWidth = Math.max(1, info.rcWork.right - info.rcWork.left);
      const workHeight = Math.max(1, info.rcWork.bottom - info.rcWork.top);
      displays.push({
        id: `display:${index}`,
        deviceName: decodeUtf16Array(info.szDevice) || `DISPLAY${index}`,
        primary: (info.dwFlags & MONITORINFOF_PRIMARY) !== 0,
        bounds: { x: info.rcMonitor.left, y: info.rcMonitor.top, width, height },
        workArea: { x: info.rcWork.left, y: info.rcWork.top, width: workWidth, height: workHeight },
        scaleFactor,
      });
      index += 1;
    }
    return true;
  }, koffi.pointer(MonitorEnumProc));

  try {
    EnumDisplayMonitors(null, null, cb, 0);
  } finally {
    koffi.unregister(cb);
  }

  if (displays.length === 0) {
    const vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
    const vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
    const vw = Math.max(1, GetSystemMetrics(SM_CXVIRTUALSCREEN));
    const vh = Math.max(1, GetSystemMetrics(SM_CYVIRTUALSCREEN));
    displays.push({
      id: "display:1",
      deviceName: "DISPLAY1",
      primary: true,
      bounds: { x: vx, y: vy, width: vw, height: vh },
      workArea: { x: vx, y: vy, width: vw, height: vh },
      scaleFactor: 1,
    });
  }
  return displays;
}

// Pure PNG encoder (Sub filter + zlib)
const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const out = Buffer.allocUnsafe(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function downscaleBgraToRgb(bgra, srcW, srcH, dstW, dstH) {
  const rgb = Buffer.allocUnsafe(dstW * dstH * 3);
  if (srcW === dstW && srcH === dstH) {
    for (let i = 0, j = 0; i < bgra.length; i += 4, j += 3) {
      rgb[j] = bgra[i + 2];
      rgb[j + 1] = bgra[i + 1];
      rgb[j + 2] = bgra[i];
    }
    return rgb;
  }
  const xScale = srcW / dstW;
  const yScale = srcH / dstH;
  const maxX = srcW - 1;
  const maxY = srcH - 1;
  for (let dy = 0; dy < dstH; dy++) {
    const sy = (dy + 0.5) * yScale - 0.5;
    const y0 = Math.max(0, Math.min(maxY, Math.floor(sy)));
    const y1 = Math.min(maxY, y0 + 1);
    const fy = Math.max(0, Math.min(1, sy - y0));
    const fy0 = 1 - fy;
    const row0 = y0 * srcW * 4;
    const row1 = y1 * srcW * 4;
    for (let dx = 0; dx < dstW; dx++) {
      const sx = (dx + 0.5) * xScale - 0.5;
      const x0 = Math.max(0, Math.min(maxX, Math.floor(sx)));
      const x1 = Math.min(maxX, x0 + 1);
      const fx = Math.max(0, Math.min(1, sx - x0));
      const fx0 = 1 - fx;
      const i00 = row0 + x0 * 4;
      const i10 = row0 + x1 * 4;
      const i01 = row1 + x0 * 4;
      const i11 = row1 + x1 * 4;
      const w00 = fx0 * fy0;
      const w10 = fx * fy0;
      const w01 = fx0 * fy;
      const w11 = fx * fy;
      const o = (dy * dstW + dx) * 3;
      rgb[o] = Math.round(
        bgra[i00 + 2] * w00 + bgra[i10 + 2] * w10 + bgra[i01 + 2] * w01 + bgra[i11 + 2] * w11,
      );
      rgb[o + 1] = Math.round(
        bgra[i00 + 1] * w00 + bgra[i10 + 1] * w10 + bgra[i01 + 1] * w01 + bgra[i11 + 1] * w11,
      );
      rgb[o + 2] = Math.round(
        bgra[i00] * w00 + bgra[i10] * w10 + bgra[i01] * w01 + bgra[i11] * w11,
      );
    }
  }
  return rgb;
}

function encodeRgbToPng(rgb, width, height) {
  const rowBytes = width * 3;
  const raw = Buffer.allocUnsafe((rowBytes + 1) * height);
  for (let y = 0; y < height; y++) {
    const rawOff = y * (rowBytes + 1);
    const rgbOff = y * rowBytes;
    raw[rawOff] = 1; // PNG Sub filter
    for (let x = 0; x < rowBytes; x++) {
      const left = x >= 3 ? rgb[rgbOff + x - 3] : 0;
      raw[rawOff + 1 + x] = (rgb[rgbOff + x] - left) & 0xff;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    PNG_SIG,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function captureRegion({ bounds, targetWidth, targetHeight }) {
  assertInteractiveDesktop();
  const { x, y, width, height } = bounds;
  const hdcScreen = GetDC(null);
  if (!hdcScreen) {
    throw makeWorkerError("driver_error", "Failed to acquire Windows screen DC.");
  }
  let hdcMem = null;
  let hBitmap = null;
  let hOld = null;
  try {
    hdcMem = CreateCompatibleDC(hdcScreen);
    if (!hdcMem) throw makeWorkerError("driver_error", "CreateCompatibleDC failed.");
    hBitmap = CreateCompatibleBitmap(hdcScreen, width, height);
    if (!hBitmap) throw makeWorkerError("driver_error", "CreateCompatibleBitmap failed.");
    hOld = SelectObject(hdcMem, hBitmap);
    if (!BitBlt(hdcMem, 0, 0, width, height, hdcScreen, x, y, SRCCOPY | CAPTUREBLT)) {
      throw makeWorkerError("driver_error", `BitBlt failed (Win32 error ${GetLastError()}).`);
    }
    const bgra = Buffer.allocUnsafe(width * height * 4);
    const bmi = {
      biSize: koffi.sizeof(BITMAPINFOHEADER),
      biWidth: width,
      biHeight: -height, // top-down
      biPlanes: 1,
      biBitCount: 32,
      biCompression: BI_RGB,
      biSizeImage: 0,
      biXPelsPerMeter: 0,
      biYPelsPerMeter: 0,
      biClrUsed: 0,
      biClrImportant: 0,
    };
    const lines = GetDIBits(hdcMem, hBitmap, 0, height, bgra, bmi, DIB_RGB_COLORS);
    if (lines === 0) {
      throw makeWorkerError("driver_error", `GetDIBits failed (Win32 error ${GetLastError()}).`);
    }
    const dstW = Math.max(1, targetWidth);
    const dstH = Math.max(1, targetHeight);
    const rgb = downscaleBgraToRgb(bgra, width, height, dstW, dstH);
    const png = encodeRgbToPng(rgb, dstW, dstH);
    return {
      pngBase64: png.toString("base64"),
      captureBounds: bounds,
      imageWidth: dstW,
      imageHeight: dstH,
    };
  } finally {
    if (hdcMem && hOld) SelectObject(hdcMem, hOld);
    if (hBitmap) DeleteObject(hBitmap);
    if (hdcMem) DeleteDC(hdcMem);
    ReleaseDC(null, hdcScreen);
  }
}

function listWindows({ includeMinimized }) {
  const foregroundId = hwndKey(GetForegroundWindow());
  const results = [];
  const cb = koffi.register((hwnd) => {
    if (!IsWindowVisible(hwnd)) return true;
    if (!includeMinimized && IsIconic(hwnd)) return true;
    if (DwmGetWindowAttribute) {
      const cloaked = [0];
      if (DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, cloaked, 4) === 0 && cloaked[0] !== 0) {
        return true;
      }
    }
    const title = readWindowTitle(hwnd);
    if (!title) return true;
    const desc = describeWindow(hwnd, foregroundId);
    if (desc && desc.bounds.width > 1 && desc.bounds.height > 1) {
      results.push(desc);
    }
    return true;
  }, koffi.pointer(EnumWindowsProc));

  try {
    EnumWindows(cb, 0);
  } finally {
    koffi.unregister(cb);
  }
  return results;
}

function getWindowAtPoint({ x, y }) {
  const hwnd = WindowFromPoint({ x: Math.round(x), y: Math.round(y) });
  if (!hwnd) return null;
  const root = GetAncestor(hwnd, GA_ROOT) || hwnd;
  return describeWindow(root);
}

function getForegroundWindow() {
  const hwnd = GetForegroundWindow();
  return hwnd ? describeWindow(hwnd) : null;
}

async function focusWindow({ windowId, titleContains, executableName }, startGen) {
  const windows = listWindows({ includeMinimized: true });
  const match = windows.find((win) => {
    if (windowId && win.id === windowId) return true;
    if (titleContains && win.title.toLowerCase().includes(titleContains.toLowerCase())) return true;
    if (executableName && win.executableName.toLowerCase() === executableName.toLowerCase()) {
      return true;
    }
    return false;
  });
  if (!match) {
    throw makeWorkerError("invalid_input", "No matching visible window found.");
  }
  assertTargetWindowSafe(match);
  const hwnd = hwndMap.get(match.id);
  if (!hwnd) {
    throw makeWorkerError("driver_error", `Window handle ${match.id} is no longer valid.`);
  }
  if (IsIconic(hwnd)) {
    ShowWindow(hwnd, SW_RESTORE);
  }
  const fg = GetForegroundWindow();
  const fgTid = fg ? GetWindowThreadProcessId(fg, [0]) : 0;
  const targetTid = GetWindowThreadProcessId(hwnd, [0]);
  const myTid = GetCurrentThreadId();
  let attachedFg = false;
  let attachedTarget = false;
  try {
    if (fgTid && fgTid !== myTid) {
      attachedFg = Boolean(AttachThreadInput(myTid, fgTid, true));
    }
    if (targetTid && targetTid !== myTid) {
      attachedTarget = Boolean(AttachThreadInput(myTid, targetTid, true));
    }
    // An empty mouse move makes this process the last input source, which Windows
    // requires before it lets a background process take the foreground.
    sendInputs([
      {
        type: INPUT_MOUSE,
        u: {
          mi: { dx: 0, dy: 0, mouseData: 0, dwFlags: MOUSEEVENTF_MOVE, time: 0, dwExtraInfo: 0 },
        },
      },
    ]);
    BringWindowToTop(hwnd);
    SetForegroundWindow(hwnd);
  } finally {
    if (attachedTarget) AttachThreadInput(myTid, targetTid, false);
    if (attachedFg) AttachThreadInput(myTid, fgTid, false);
  }
  const deadline = Date.now() + FOCUS_WAIT_MS;
  while (hwndKey(GetForegroundWindow()) !== match.id) {
    if (Date.now() >= deadline) {
      throw makeWorkerError(
        "window_not_focused",
        `Windows did not bring "${match.title || match.executableName}" to the front.`,
      );
    }
    await sleepAbortable(20, startGen);
  }
  return describeWindow(hwnd) || { ...match, focused: true, minimized: false };
}

function assertExpectedForeground(expectedProcessId, detail) {
  if (expectedProcessId === undefined) return;
  const pidOut = [0];
  const hwnd = GetForegroundWindow();
  if (hwnd) GetWindowThreadProcessId(hwnd, pidOut);
  if (pidOut[0] >>> 0 === expectedProcessId) return;
  const title = hwnd ? readWindowTitle(hwnd) : "";
  throw makeWorkerError(
    "window_not_focused",
    `The target window lost focus to "${title || "another window"}". ${detail} Take a screenshot, then call computer_focus_window.`,
  );
}

function openApp({ app, args }) {
  assertInteractiveDesktop();
  const executable = String(app).trim();
  if (!executable) {
    throw makeWorkerError("invalid_input", "App name or path must not be empty.");
  }
  return new Promise((resolve, reject) => {
    try {
      const child = childProcess.spawn(executable, Array.isArray(args) ? args : [], {
        detached: true,
        stdio: "ignore",
        windowsHide: false,
        shell: false,
      });
      let settled = false;
      child.once("error", (err) => {
        if (settled) return;
        settled = true;
        reject(makeWorkerError("driver_error", `Failed to launch "${executable}": ${err.message}`));
      });
      child.once("spawn", () => {
        if (settled) return;
        settled = true;
        child.unref();
        resolve({ processId: child.pid ?? 0 });
      });
    } catch (err) {
      reject(makeWorkerError("driver_error", `Failed to launch "${executable}": ${err.message}`));
    }
  });
}

function mouseMove({ x, y }) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  assertTargetWindowSafe(getWindowAtPoint({ x: rx, y: ry }));
  if (!SetCursorPos(rx, ry)) {
    throw makeWorkerError(
      "driver_error",
      `SetCursorPos(${rx}, ${ry}) failed (Win32 error ${GetLastError()}).`,
    );
  }
  return { ok: true };
}

async function mouseClick({ x, y, button, doubleClick }, startGen) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  assertTargetWindowSafe(getWindowAtPoint({ x: rx, y: ry }));
  if (!SetCursorPos(rx, ry)) {
    throw makeWorkerError("driver_error", `SetCursorPos(${rx}, ${ry}) failed.`);
  }
  const { down, up } = mouseFlagsForButton(button);
  const clicks = doubleClick ? 2 : 1;
  for (let i = 0; i < clicks; i++) {
    checkAborted(startGen);
    heldMouseButtons.add(button);
    try {
      sendInputs([
        {
          type: INPUT_MOUSE,
          u: { mi: { dx: 0, dy: 0, mouseData: 0, dwFlags: down, time: 0, dwExtraInfo: 0 } },
        },
      ]);
      await sleepAbortable(20, startGen);
      sendInputs([
        {
          type: INPUT_MOUSE,
          u: { mi: { dx: 0, dy: 0, mouseData: 0, dwFlags: up, time: 0, dwExtraInfo: 0 } },
        },
      ]);
      heldMouseButtons.delete(button);
    } finally {
      if (heldMouseButtons.has(button)) {
        releaseAllInput();
      }
    }
    if (i + 1 < clicks) {
      await sleepAbortable(40, startGen);
    }
  }
  return { ok: true };
}

async function mouseDrag({ fromX, fromY, toX, toY, button, steps }, startGen) {
  const sx = Math.round(fromX);
  const sy = Math.round(fromY);
  const ex = Math.round(toX);
  const ey = Math.round(toY);
  assertTargetWindowSafe(getWindowAtPoint({ x: sx, y: sy }));
  assertTargetWindowSafe(getWindowAtPoint({ x: ex, y: ey }));
  if (!SetCursorPos(sx, sy)) {
    throw makeWorkerError("driver_error", `SetCursorPos(${sx}, ${sy}) failed.`);
  }
  const { down, up } = mouseFlagsForButton(button);
  const totalSteps = Math.max(1, Math.min(60, Math.round(steps || 10)));
  heldMouseButtons.add(button);
  try {
    sendInputs([
      {
        type: INPUT_MOUSE,
        u: { mi: { dx: 0, dy: 0, mouseData: 0, dwFlags: down, time: 0, dwExtraInfo: 0 } },
      },
    ]);
    for (let i = 1; i <= totalSteps; i++) {
      await sleepAbortable(15, startGen);
      const t = i / totalSteps;
      const cx = Math.round(sx + (ex - sx) * t);
      const cy = Math.round(sy + (ey - sy) * t);
      assertTargetWindowSafe(getWindowAtPoint({ x: cx, y: cy }));
      SetCursorPos(cx, cy);
    }
    sendInputs([
      {
        type: INPUT_MOUSE,
        u: { mi: { dx: 0, dy: 0, mouseData: 0, dwFlags: up, time: 0, dwExtraInfo: 0 } },
      },
    ]);
    heldMouseButtons.delete(button);
  } finally {
    if (heldMouseButtons.has(button)) {
      releaseAllInput();
    }
  }
  return { ok: true };
}

function mouseScroll({ x, y, deltaX, deltaY }) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  assertTargetWindowSafe(getWindowAtPoint({ x: rx, y: ry }));
  SetCursorPos(rx, ry);
  const inputs = [];
  if (deltaY) {
    inputs.push({
      type: INPUT_MOUSE,
      u: {
        mi: {
          dx: 0,
          dy: 0,
          mouseData: (Math.round(deltaY) * WHEEL_DELTA) >>> 0,
          dwFlags: MOUSEEVENTF_WHEEL,
          time: 0,
          dwExtraInfo: 0,
        },
      },
    });
  }
  if (deltaX) {
    inputs.push({
      type: INPUT_MOUSE,
      u: {
        mi: {
          dx: 0,
          dy: 0,
          mouseData: (Math.round(deltaX) * WHEEL_DELTA) >>> 0,
          dwFlags: MOUSEEVENTF_HWHEEL,
          time: 0,
          dwExtraInfo: 0,
        },
      },
    });
  }
  if (inputs.length > 0) sendInputs(inputs);
  return { ok: true };
}

// Sent messages (another app emptying the clipboard) are only handled while peeking.
function handleSentMessages() {
  const msg = { hwnd: null, message: 0, wParam: 0, lParam: 0, time: 0, pt: { x: 0, y: 0 } };
  PeekMessageW(msg, null, 0, 0, PM_NOREMOVE);
}

async function withClipboard(owner, run) {
  const deadline = Date.now() + FOCUS_WAIT_MS;
  while (!OpenClipboard(owner)) {
    if (Date.now() >= deadline) {
      throw makeWorkerError("driver_error", "Another app is holding the clipboard.");
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  try {
    return run();
  } finally {
    CloseClipboard();
  }
}

function readClipboard() {
  const entries = [];
  for (let format = EnumClipboardFormats(0); format; format = EnumClipboardFormats(format)) {
    if (UNCOPYABLE_CLIPBOARD_FORMATS.has(format) || (format >= 0x300 && format <= 0x3ff)) continue;
    const handle = GetClipboardData(format);
    if (!handle) continue;
    const size = Number(GlobalSize(handle));
    const pointer = size > 0 ? GlobalLock(handle) : null;
    if (!pointer) continue;
    const data = Buffer.alloc(size);
    ReadMemory(data, pointer, size);
    GlobalUnlock(handle);
    entries.push({ format, data });
  }
  return entries;
}

function writeClipboard(entries) {
  // Keeps this traffic out of clipboard history and cloud clipboard sync.
  const exclude = RegisterClipboardFormatW("ExcludeClipboardContentFromMonitorProcessing");
  if (!EmptyClipboard()) return false;
  const marked = [...entries, { format: exclude, data: Buffer.alloc(1) }];
  return marked.every(({ format, data }) => {
    const handle = GlobalAlloc(GMEM_MOVEABLE, data.length);
    const pointer = handle ? GlobalLock(handle) : null;
    if (!pointer) return false;
    WriteMemory(pointer, data, data.length);
    GlobalUnlock(handle);
    if (SetClipboardData(format, handle)) return true;
    GlobalFree(handle);
    return false;
  });
}

// Windows 11 Notepad corrupts injected Unicode key events, so such text is pasted instead.
async function pasteText(text, expectedProcessId, startGen) {
  const owner = CreateWindowExW(0, "STATIC", "", 0, 0, 0, 0, 0, HWND_MESSAGE, null, null, null);
  if (!owner) throw makeWorkerError("driver_error", "Could not prepare the clipboard.");
  let previous = null;
  let sequence = 0;
  try {
    const data = Buffer.from(`${text.replace(/\n/g, "\r\n")}\0`, "utf16le");
    await withClipboard(owner, () => {
      previous = readClipboard();
      const written = writeClipboard([{ format: CF_UNICODETEXT, data }]);
      sequence = GetClipboardSequenceNumber();
      if (!written) throw makeWorkerError("driver_error", "Could not write to the clipboard.");
    });
    checkAborted(startGen);
    assertExpectedForeground(expectedProcessId, "Nothing was typed.");
    await pressKeys({ keys: ["ctrl", "v"] }, startGen);
    handleSentMessages();
  } finally {
    try {
      if (previous) {
        // Not abortable: restoring early would make the target paste the old contents.
        await new Promise((resolve) => setTimeout(resolve, PASTE_SETTLE_MS));
        handleSentMessages();
        await withClipboard(owner, () => {
          // Something newer was copied meanwhile; leave it.
          if (GetClipboardSequenceNumber() === sequence) writeClipboard(previous);
        });
      }
    } finally {
      DestroyWindow(owner);
    }
  }
}

async function typeText({ text, delayMs, expectedProcessId }, startGen) {
  assertTargetWindowSafe(getForegroundWindow());
  const normalized = String(text).replace(/\r\n/g, "\n");
  const delay = Math.max(MIN_TYPE_DELAY_MS, Math.min(200, Math.round(delayMs || 0)));

  // Trailing newlines stay real Enter presses, so a message or command is still submitted.
  const body = normalized.replace(/\n+$/, "");
  const pasted = /[^\x00-\x7f]/.test(body) ? body.length : 0;
  if (pasted > 0) await pasteText(body, expectedProcessId, startGen);

  for (let i = pasted; i < normalized.length; i++) {
    checkAborted(startGen);
    assertExpectedForeground(
      expectedProcessId,
      `Typing stopped after ${i} of ${normalized.length} characters.`,
    );
    const codeUnit = normalized.charCodeAt(i);
    if (codeUnit === 0x0a) {
      // Enter
      sendInputs([
        {
          type: INPUT_KEYBOARD,
          u: { ki: { wVk: 0x0d, wScan: 0, dwFlags: 0, time: 0, dwExtraInfo: 0 } },
        },
        {
          type: INPUT_KEYBOARD,
          u: { ki: { wVk: 0x0d, wScan: 0, dwFlags: KEYEVENTF_KEYUP, time: 0, dwExtraInfo: 0 } },
        },
      ]);
    } else if (codeUnit === 0x09) {
      // Tab
      sendInputs([
        {
          type: INPUT_KEYBOARD,
          u: { ki: { wVk: 0x09, wScan: 0, dwFlags: 0, time: 0, dwExtraInfo: 0 } },
        },
        {
          type: INPUT_KEYBOARD,
          u: { ki: { wVk: 0x09, wScan: 0, dwFlags: KEYEVENTF_KEYUP, time: 0, dwExtraInfo: 0 } },
        },
      ]);
    } else {
      // KEYEVENTF_UNICODE sends arbitrary UTF-16 code units (BMP + surrogate pairs).
      sendInputs([
        {
          type: INPUT_KEYBOARD,
          u: {
            ki: { wVk: 0, wScan: codeUnit, dwFlags: KEYEVENTF_UNICODE, time: 0, dwExtraInfo: 0 },
          },
        },
        {
          type: INPUT_KEYBOARD,
          u: {
            ki: {
              wVk: 0,
              wScan: codeUnit,
              dwFlags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
              time: 0,
              dwExtraInfo: 0,
            },
          },
        },
      ]);
    }
    await sleepAbortable(delay, startGen);
  }
  return { ok: true };
}

async function pressKeys({ keys, holdMs, expectedProcessId }, startGen) {
  assertTargetWindowSafe(getForegroundWindow());
  assertExpectedForeground(expectedProcessId, "No keys were pressed.");
  const vks = keys.map(resolveVk);
  const hold = Math.max(0, Math.min(2000, Math.round(holdMs || 25)));
  try {
    for (const vk of vks) {
      checkAborted(startGen);
      heldKeys.add(vk);
      const flags = EXTENDED_VKS.has(vk) ? KEYEVENTF_EXTENDEDKEY : 0;
      sendInputs([
        {
          type: INPUT_KEYBOARD,
          u: { ki: { wVk: vk, wScan: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
        },
      ]);
    }
    await sleepAbortable(hold, startGen);
    for (let i = vks.length - 1; i >= 0; i--) {
      const vk = vks[i];
      const flags = KEYEVENTF_KEYUP | (EXTENDED_VKS.has(vk) ? KEYEVENTF_EXTENDEDKEY : 0);
      sendInputs([
        {
          type: INPUT_KEYBOARD,
          u: { ki: { wVk: vk, wScan: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
        },
      ]);
      heldKeys.delete(vk);
    }
  } finally {
    if (heldKeys.size > 0) {
      releaseAllInput();
    }
  }
  return { ok: true };
}

async function handleRequest(req) {
  const startGen = abortGeneration;
  switch (req.method) {
    case "ping":
      return { ok: true, inputSize: INPUT_SIZE, selfElevated };
    case "listDisplays":
      return listDisplays();
    case "captureRegion":
      return captureRegion(req.params);
    case "mouseMove":
      return mouseMove(req.params);
    case "mouseClick":
      return await mouseClick(req.params, startGen);
    case "mouseDrag":
      return await mouseDrag(req.params, startGen);
    case "mouseScroll":
      return mouseScroll(req.params);
    case "typeText":
      return await typeText(req.params, startGen);
    case "pressKeys":
      return await pressKeys(req.params, startGen);
    case "listWindows":
      return listWindows(req.params);
    case "focusWindow":
      return await focusWindow(req.params, startGen);
    case "openApp":
      return await openApp(req.params);
    case "getWindowAtPoint":
      return getWindowAtPoint(req.params);
    case "getForegroundWindow":
      return getForegroundWindow();
    case "releaseAllInput":
      releaseAllInput();
      return { ok: true };
    case "abort":
      abortGeneration += 1;
      releaseAllInput();
      return { ok: true };
    case "registerEmergencyStopHotkey":
      return registerEmergencyStopHotkey(req.params.shortcut);
    default:
      throw makeWorkerError("invalid_input", `Unknown computer-use worker method: ${req.method}`);
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }
  if (req.method === "abort") {
    abortGeneration += 1;
    releaseAllInput();
    writeMessage({ id: req.id, ok: true, result: { ok: true } });
    return;
  }
  Promise.resolve()
    .then(() => handleRequest(req))
    .then((result) => {
      writeMessage({ id: req.id, ok: true, result });
    })
    .catch((err) => {
      releaseAllInput();
      writeMessage({
        id: req.id,
        ok: false,
        code: err?.computerUseCode || "driver_error",
        reason: err?.message || "Windows computer-use worker error.",
      });
    });
});

function cleanupAndExit(code) {
  try {
    releaseAllInput();
  } catch {
    // ignore
  }
  try {
    if (hotkeyRegistered) UnregisterHotKey(null, HOTKEY_ID);
  } catch {
    // ignore
  }
  process.exit(code);
}

rl.on("close", () => cleanupAndExit(0));
process.on("SIGTERM", () => cleanupAndExit(0));
process.on("SIGINT", () => cleanupAndExit(0));
process.on("uncaughtException", (err) => {
  process.stderr.write(`computer-use worker uncaughtException: ${err?.stack || err}\n`);
  cleanupAndExit(1);
});

writeMessage({ event: "ready" });

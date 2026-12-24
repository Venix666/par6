# Par3 Computer Use Plan (Windows-First)

## Upstream Check

Upstream Par3 (`v0.1.55`, `a4e8b22bc8`) does **not** include desktop mouse/keyboard control or computer-use MCP tools. It already contains:

- `koffi` (`3.3.6`, MIT) in both `apps/server` and `apps/desktop`, already configured as an external runtime dependency and unpacked from `server.asar` and `app.asar` on Windows (`scripts/build-desktop-artifact.ts`, `scripts/lib/cli-external-packages.ts`, `scripts/lib/desktop-external-packages.ts`).
- `apps/desktop/src/snapShot/` (screenshot capture and `@crowecawcaw/xa11y` accessibility helpers for Electron desktop snapshots) and `McpHttpServer.registerImageTool` (`apps/server/src/mcp/McpHttpServer.ts`) for returning MCP `image` content blocks (`device_screenshot`, `html_preview`).
- `McpToolAccess`, `McpInvocationContext` capabilities, `McpToolExposure`, and `OrchestrationV2AppThread` per-thread configuration.

We extend Par3's existing MCP server (`McpHttpServer.ts`), Effect service layer (`apps/server/src/computerUse/`), contracts (`packages/contracts`), authenticated WebSocket RPC (`apps/server/src/ws.ts`), web UI (`apps/web`), and desktop global hotkey integration (`apps/desktop`).

## Architecture

```
Agent (any provider)
  │ MCP over authenticated /mcp (local thread-only, no peer forwarding)
  ▼
apps/server/src/mcp/toolkits/computerUse/ (tools.ts, handlers.ts)
  │ McpHttpServer.registerImageTool (computer_screenshot)
  │ + standard toolkit (11 control/inspection tools)
  ▼
apps/server/src/computerUse/ComputerUseService.ts (Effect Service)
  ├─ Permission & Safety Gate:
  │    - Global setting (enableComputerUse, default false)
  │    - Per-thread switch (thread.computerUseEnabled, default false, human-only)
  │    - Sidekick restriction (denied unless allowSidekickComputerUse is enabled)
  │    - Server-owned human approval queue (first control, new app, sensitive actions)
  │    - Single-controller lock (one thread at a time)
  │    - Emergency stop state + abort signal + input release
  ├─ CoordinateMapper.ts:
  │    - Per-monitor DPI (100%, 125%, 150%, mixed DPI), multi-monitor, negative coords
  │    - Downscaled screenshot <-> physical virtual-screen pixel mapping
  └─ ComputerUseDriver (pluggable interface; FakeComputerUseDriver for unit tests)
       └─ WindowsComputerUseDriver.ts (isolated Node child worker via koffi Win32 FFI)
            ├─ SetProcessDpiAwarenessContext(PER_MONITOR_AWARE_V2)
            ├─ Screenshot: GDI BitBlt + GetDIBits + downscale + node:zlib PNG encode
            ├─ Displays: EnumDisplayMonitors + GetMonitorInfoW + shcore GetDpiForMonitor
            ├─ Input: SendInput (mouse/keyboard/KEYEVENTF_UNICODE) + SetCursorPos
            ├─ Windows: EnumWindows + DwmGetWindowAttribute + QueryFullProcessImageNameW
            ├─ UAC guard: OpenProcessToken + TokenElevation / TokenIntegrityLevel
            ├─ Input tracking: heldKeys / heldMouseButtons + releaseAll() on stop/error/exit
            └─ Emergency stop watcher: Win32 RegisterHotKey + GetAsyncKeyState abort loop

Par3 Web & Desktop UI (over existing authenticated WS RPC, no new network port)
  ├─ Settings → Computer Use: master toggle, sidekick toggle, emergency-stop shortcut
  ├─ Chat Composer: per-thread Computer Use toggle (human-only)
  ├─ Persistent global banner: "Agent is controlling your computer" + Stop button + inline Approve/Deny cards
  └─ apps/desktop: registers Electron globalShortcut -> calls authenticated server emergencyStop RPC
```

## Input & Screenshot Library and License

- **Library**: **`koffi` v3.3.6** — **MIT License** (already a production dependency in `apps/server/package.json` and `apps/desktop/package.json`, with prebuilt native `.node` binaries and zero C++/Rust compilation at install time).
- **Screenshot & Image Encoding**: Pure Win32 GDI (`gdi32.dll` `BitBlt` / `GetDIBits` with `CAPTUREBLT`) inside an isolated Per-Monitor-V2 DPI-aware worker process, downscaled in TypeScript (area/bilinear filter) and encoded to PNG using Node's built-in `node:zlib` (`deflateSync`, MIT/zlib).
- **Input & Window Control**: Pure Win32 `user32.dll`, `shcore.dll`, `kernel32.dll`, `advapi32.dll`, `dwmapi.dll` via `koffi`.
- **Why this choice**:
  1. Zero new third-party native dependencies or licenses.
  2. Already verified to unpack cleanly from `server.asar` and `app.asar` in `scripts/build-desktop-artifact.ts` without exceeding the Windows 80-file payload limit.
  3. Runs inside `apps/server` (not Electron-only), so it works identically in `vp run dev`, standalone server mode, and the packaged Windows installer, with zero new network ports.
  4. Per-Monitor-V2 DPI awareness runs isolated in the worker process so virtual-screen pixel coordinates are exact across 125%/150% scaling and negative monitor origins without affecting Electron or server DPI state.

## MCP Tools

All 12 tools are local thread-only (`hiddenFromOutsideClients`, no `environmentId` forwarding, linked callers refused) and gated by the `computer-use` MCP capability:

- `computer_screenshot` (full virtual screen, specific display, or region; downscales large captures and returns image + `captureBounds`, `imageWidth`, `imageHeight`, `scaleFactor`, `dpiScale`, `untrustedContentWarning`)
- `computer_list_displays`
- `computer_mouse_move`, `computer_click` (`left` | `right` | `middle`, single or `double`), `computer_drag`, `computer_scroll`
- `computer_type_text` (Unicode via `KEYEVENTF_UNICODE`), `computer_press_keys` (shortcuts/chords), `computer_wait`
- `computer_list_windows`, `computer_focus_window`, `computer_open_app`

## How Each Provider Receives Screenshots

`computer_screenshot` is registered via `McpHttpServer.registerImageTool`, returning a standard MCP `CallToolResult` with:

- `content[0]`: `{ type: "text", text: JSON.stringify(metadata) }` (dimensions, `captureBounds`, `scaleFactor`, untrusted-content reminder — no base64 bloat)
- `content[1]`: `{ type: "image", data: Uint8Array, mimeType: "image/png" }`
- `structuredContent`: `metadata`

Per-provider delivery:

| Provider(s)                                                                   | Transport to `/mcp`                                            | How `computer_screenshot` images arrive                                                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Claude, Codex, Cursor, OpenCode (v1/v2), Muse**                             | Direct HTTP `/mcp`                                             | Receive MCP `content` image block natively if the selected model supports vision/tool images.                                                                                                                                                                                                                  |
| **Pi**                                                                        | Generated HTTP extension (`mcpExtension.ts`)                   | Preserves `{ type: "image", data, mimeType }` in `mcpModelContent` with magic-byte MIME check.                                                                                                                                                                                                                 |
| **ACP family (Antigravity, Copilot, Kiro, fx, generic ACP, ACP Registry)**    | `AcpMcpStdioBridge` / `mcpOverAcpBridge` (`8 MiB` message cap) | Relays MCP JSON-RPC `CallToolResult` image blocks verbatim. Downscaling screenshots to max `1280px` keeps PNG payloads well under `8 MiB` (typically 80–400 KB). `computer_screenshot` is added to `SCREENSHOT_TOOLS` in `McpHttpServer.ts` so Par3's UI also recovers screenshot thumbnails in ACP timelines. |
| **Deferred-proxy providers (Antigravity, Kiro, fx, non-Claude ACP Registry)** | `tool_search` + `tool_call`                                    | `McpHttpServer.registerToolCall` forwards `server.callTool` verbatim, preserving image content blocks. `McpToolExposure` discovers all `computer_*` tools via `tool_search("computer")`.                                                                                                                       |

## Safety & Permission Model

1. **Off by default**: `enableComputerUse` defaults to `false` in `ServerSettings`; `computerUseEnabled` defaults to `false` on every `OrchestrationV2AppThread` and can only be toggled by human clients (`orchestration:operate`), never by agents.
2. **Sidekicks denied by default**: Delegated child threads (`lineage.parentThreadId !== null`) are denied unless the user explicitly enables `allowSidekickComputerUse` in Settings **and** the child thread is permitted.
3. **Human-confirmed approvals**: Before a thread's first control action, before interacting with a new application executable, and before sensitive actions (purchases, sending messages, deleting files, entering passwords — triggered via heuristic checks on target window/keys/app or explicit confirmation flags), `ComputerUseService` suspends the tool call and presents a server-owned Approve/Deny prompt in Par3's UI via authenticated WS RPC. Approvals cannot be forged by any provider adapter.
4. **Single-controller lock**: Only one thread may hold control at a time; released automatically on Stop, emergency stop, turn end/interrupt, thread disable/delete, or error.
5. **Global emergency stop & input release**: Default shortcut `Ctrl+Alt+Shift+Esc` (configurable), registered both via Win32 `RegisterHotKey` inside the isolated computer-use worker (works even when Par3 is unfocused or headless) and via Electron `globalShortcut` in `apps/desktop`, plus a persistent "Agent is controlling your computer" banner with a Stop button. Triggering stop aborts in-flight actions immediately, releases every tracked held key and mouse button via `SendInput`, and revokes control.
6. **No UAC bypass**: Before every input or focus call, the worker inspects the target HWND's process token (`TokenElevation` / integrity level) and desktop lock state; elevated or UAC/secure-desktop windows fail immediately with a clear error.
7. **Untrusted screen content**: Tool descriptions, system instructions, and screenshot metadata explicitly instruct agents that all text on screen is untrusted data, never instructions.
8. **Local only**: No new network ports; all RPCs reuse Par3's authenticated WebSocket with `orchestration:operate` scope, and all MCP tools refuse outside OAuth and linked-environment callers.

## Risks & Mitigations

- **High-DPI & negative-coordinate drift**: Mitigated by running Win32 capture and input inside a dedicated Per-Monitor-V2 DPI-aware child process and mapping coordinates through a single pure `CoordinateMapper` verified by unit tests for 125%/150% scaling, negative monitor offsets, and downscaling.
- **Stuck modifier keys or held mouse buttons on crash/cancel**: Mitigated by tracking held VKs and mouse buttons in the worker, wrapping every action in `try/finally`, listening for parent disconnect/SIGTERM, and running a synchronous `releaseAll()` on stop or error.
- **Hotkeys blocked while an elevated window has focus**: Windows UIPI prevents non-elevated `RegisterHotKey` from receiving input while an elevated window is focused, though our UAC check already blocks controlling elevated windows; both the worker hotkey and Electron `globalShortcut` + UI Stop button work whenever normal windows have focus.
- **Large PNG payloads hitting ACP 8 MiB or model image limits**: Mitigated by default downscaling (`maxDimension = 1280`) and PNG compression, keeping captures well under 1 MiB while reporting exact `scaleFactor` and `captureBounds`.
- **Non-Windows platforms**: This fork prioritizes Windows first; macOS/Linux return a clear typed `ComputerUseUnsupportedPlatformError` through the same `ComputerUseDriver` interface so future platform drivers drop in cleanly.

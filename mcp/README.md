# Montage MCP server

Lets Claude (Claude Desktop, Claude Code, or any [MCP](https://modelcontextprotocol.io) client) open Montage and edit videos in it: create or open a project, import media, cut, trim, and arrange clips, add titles and shapes, reframe, look at the result frame by frame, save it, and export it.

Claude drives the **real Montage window**, so you watch every edit live. Every change Claude makes is one step on Montage's undo stack, so `Ctrl+Z` works as usual. Projects are ordinary `.montage` files.

```text
Claude ──stdio──▶ mcp/server.js ──HTTP on 127.0.0.1 + token──▶ Montage (main process)
                  (this folder)                                  │ IPC
                                                                 ▼
                                                     src/js/automation.js → the same
                                                     store / exporter code the UI uses
```

- **No extra dependencies.** The server is plain Node 18+. `npm install` for Montage is all you need.
- **Starts Montage for you.** If Montage is closed, the first tool call opens it. If you already have it open, Claude attaches to *your* window.

## Setup

Run `npm install` in the repo once (it installs Electron and FFmpeg).

### Claude Code

Inside this repo, nothing to do: the project's [`.mcp.json`](../.mcp.json) registers the server, and Claude Code asks you to approve it the first time.

To use it from any folder, register it for your user:

```bash
claude mcp add --scope user --transport stdio montage -- node C:\dev\montage\mcp\server.js
```

### Claude Desktop

Open **Settings → Developer → Edit Config**. That opens `%APPDATA%\Claude\claude_desktop_config.json` on Windows, or `~/Library/Application Support/Claude/claude_desktop_config.json` on macOS. Add:

```json
{
  "mcpServers": {
    "montage": {
      "command": "node",
      "args": ["C:\\dev\\montage\\mcp\\server.js"]
    }
  }
}
```

Restart Claude Desktop. The Montage tools then appear in the tools menu. `node` must be on your `PATH`. If it isn't, use the full path to `node.exe`.

### Using an installed Montage instead of the dev checkout

Set `MONTAGE_APP` to the installed executable. The server will launch that app instead of `electron .`:

```json
"env": { "MONTAGE_APP": "C:\\Users\\you\\AppData\\Local\\Programs\\Montage\\Montage.exe" }
```

On macOS you can point it at `/Applications/Montage.app`.

## What Claude can do

| Area | Tools |
| --- | --- |
| App and project | `status`, `new_project`, `open_project`, `save_project`, `set_project_settings`, `quit_app` |
| Media | `import_media`, `analyze_media` (probe, silence detection with loudness, scene-cut detection) |
| Timeline | `get_project`, `add_clip`, `delete_range` (ripple-delete one or many ranges), `split_clips`, `trim_clip`, `move_clip`, `delete_clips`, `close_gaps`, `link_clips`, `manage_tracks`, `history` (undo/redo), `seek` |
| Look and sound | `set_clip_properties` (crop / aspect presets, fit / fill, scale, position, opacity, fades, volume, text and shape styling), `add_text` (with Montage's text styles), `add_shape` |
| Seeing the result | `capture_frames` (renders the composited output at any time, so Claude can check framing and titles), `screenshot_app` |
| Output | `export_video` (`auto` = Montage's "Same as input", lossless when possible; `copy`, `match`, or `custom` MP4/MOV/MKV/WebM/MP3/WAV), `export_status`, `cancel_export` |

Things to ask Claude:

- *"Open Montage, import `D:\footage\talk.mp4`, remove every silence longer than a second, and export it next to the original."*
- *"Make a 1080×1920 vertical version of this project with the speaker filling the frame and a 'Subtitle' style caption at the bottom."*
- *"Show me frames at 0, 10, and 20 seconds and tell me if the title is readable."*

Safety rails: Claude can't discard unsaved work, overwrite an existing file, or overwrite a source clip on export unless the call explicitly allows it. The server's instructions tell Claude to ask you first. A failed command is rolled back completely.

## How the connection works and stays private

- Automation is **off** unless Montage is started with `--automation` (the MCP server does this), or with `MONTAGE_AUTOMATION=1`. Starting it again with `--automation` while Montage is already open switches it on in the open window.
- When automation is on, Montage listens on **127.0.0.1 only**, on a random port. It requires a random 256-bit token, which it writes with the port to `~/.montage/automation.json`. That file is readable only by your user and is deleted when Montage quits.
- Requests that carry a browser `Origin` header, or a `Host` other than localhost, are refused. That way a web page can't reach the endpoint.
- The command set is fixed (no "eval"). File access is limited to what the editor already does: probing and importing media, reading and writing `.montage` files, and writing exports.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `MONTAGE_APP` | Launch this installed Montage executable (or `.app`) instead of the repo's Electron. |
| `MONTAGE_NO_LAUNCH=1` | Never start Montage. Only attach to one that is already open with automation. |
| `MONTAGE_EXTRA_ARGS` | Extra arguments for the launched app, for example `--no-sandbox` on Linux CI. |
| `MONTAGE_LAUNCH_TIMEOUT_MS` | How long to wait for the window to come up (default 60000). |
| `MONTAGE_AUTOMATION_FILE` | Alternative discovery file location. Set it the same way for Montage and for the server. |
| `MONTAGE_AUTOMATION_PORT` | Fixed port instead of a random one. |

## Protocol support

`mcp/lib/protocol.js` is a small, dependency-free stdio implementation. It is **dual-era**:

- It serves modern clients statelessly (MCP `2026-07-28`: `server/discover`, per-request `_meta`, `resultType`).
- It also serves legacy clients that open with `initialize` (`2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`).

Long calls (analysis, exports) send progress notifications when the client asks for them.

## Testing

```bash
npm test           # protocol tests, no app needed (also runs in CI)
npm run mcp:test   # end to end: launches Montage, edits generated media, captures frames, exports, verifies, quits
```

Close Montage before running `mcp:test`, because it drives its own window. The test prints the temp folder that holds its frames and exports.

## Troubleshooting

- **Tools don't show up in Claude Desktop.** Check the JSON syntax and the absolute path, then fully restart Claude Desktop. The server logs to stderr, and Claude Desktop keeps that output in its MCP logs (`mcp-server-montage.log`).
- **"Electron is not installed".** Run `npm install` in the repo, or set `MONTAGE_APP`.
- **"Montage did not start in time".** Run `npm start` once to check that the app launches on its own. You can raise `MONTAGE_LAUNCH_TIMEOUT_MS` on slow machines.
- **Frames come back black, or with a "not fully decoded" warning.** The file probably needs a preview proxy (an older AVI or ProRes file, for example). Montage builds one in the background. Wait a few seconds and capture again. Exports always use the original file.

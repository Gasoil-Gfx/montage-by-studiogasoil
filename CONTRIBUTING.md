# Contributing to Montage

Thank you for your interest in contributing to Montage! Contributions of all kinds — bug fixes, new features, UI improvements, documentation, and testing across Windows, macOS, and Linux — are welcome.

## Development Setup

Requirements:
- [Node.js](https://nodejs.org/) v18 or newer
- Git

```bash
git clone https://github.com/Gasoil-Gfx/montage-by-studiogasoil.git
cd montage-by-studiogasoil
npm install
npm start
```

FFmpeg and FFprobe are bundled via `ffmpeg-static` and `ffprobe-static`, so you do not need to install them separately.

Press `F12` (or `Ctrl+Shift+I` / `Cmd+Option+I`) inside the app window to open DevTools. `window.montage` exposes `state`, `player`, `timeline`, and `seek` for debugging.

## Project Structure

- `main.js` — Electron main process (window lifecycle, native dialogs, IPC handlers)
- `preload.js` — Context-isolated bridge (`window.api`)
- `electron/ffmpeg.js` — FFprobe metadata, thumbnails, waveforms, preview proxies, and export command builder
- `src/index.html` & `src/styles.css` — Application layout and dark desktop theme
- `src/js/store.js` — Central project state, undo/redo snapshots, and timeline edit operations
- `src/js/timeline.js` — Canvas timeline rendering, scrubbing, drag/trim, snapping, and razor tool
- `src/js/player.js` — Real-time preview playback, compositing, and interactive crop/transform overlay
- `src/js/inspector.js` — Clip and project properties panel
- `src/js/media.js` — Media bin and file import
- `src/js/exporter.js` — Export dialog, stream-copy eligibility checks, and match-source planner
- `src/js/automation.js` — Commands for the automation bridge (used by the MCP server); each edit is one undo step
- `electron/automation.js` — Opt-in localhost automation endpoint (token-protected), started with `--automation`
- `mcp/` — Zero-dependency MCP server that lets Claude drive Montage; see `mcp/README.md`

## How to Submit a Pull Request

1. Fork the repository and create a branch from `main` (for example `fix/trim-snap` or `feat/keyboard-shortcut`).
2. Keep changes focused and clean; match the existing vanilla ES module + plain CSS style (no extra runtime dependencies unless discussed in an issue first).
3. Test your changes locally (`npm start`) and run syntax checks:
   ```bash
   node --check main.js
   node --check preload.js
   node --check electron/ffmpeg.js
   npm test            # MCP protocol tests
   npm run mcp:test    # optional: full end-to-end run through the MCP server (close Montage first)
   ```
   If you add or change an editing feature, consider exposing it in `src/js/automation.js` and `mcp/lib/tools.js` too.
4. Open a Pull Request describing what changed and why.

## Reporting Bugs & Suggesting Features

- [Report a bug](../../issues/new?template=bug_report.md)
- [Request a feature](../../issues/new?template=feature_request.md)

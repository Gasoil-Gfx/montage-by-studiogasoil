<div align="center">
  <img src="docs/assets/montage-thumbnail.webp" alt="Montage — Free, lightweight video and audio editor" width="100%" />

  <br /><br />

  <h1>Montage</h1>
  <p><strong>Free, lightweight desktop software for cutting, trimming, cropping, titling, and exporting video and audio.</strong></p>

  <br />

  <p>
    <a href="../../releases/latest/download/Montage-Windows-Setup.exe"><img src="docs/assets/dl-windows.svg" width="228" alt="Download for Windows (Setup .exe)" /></a>&nbsp;
    <a href="../../releases/latest/download/Montage-macOS-arm64.dmg"><img src="docs/assets/dl-macos-arm64.svg" width="228" alt="Download for macOS Apple Silicon (.dmg)" /></a>&nbsp;
    <a href="../../releases/latest/download/Montage-Linux-x64.AppImage"><img src="docs/assets/dl-linux-appimage.svg" width="228" alt="Download for Linux (.AppImage)" /></a>
  </p>
  <p>
    <a href="../../releases/latest/download/Montage-Windows-Portable.exe"><img src="docs/assets/dl-windows-portable.svg" width="228" alt="Download for Windows Portable (.exe)" /></a>&nbsp;
    <a href="../../releases/latest/download/Montage-macOS-x64.dmg"><img src="docs/assets/dl-macos-x64.svg" width="228" alt="Download for macOS Intel (.dmg)" /></a>&nbsp;
    <a href="../../releases/latest/download/Montage-Linux-x64.deb"><img src="docs/assets/dl-linux-deb.svg" width="228" alt="Download for Linux Debian and Ubuntu (.deb)" /></a>
  </p>
  <p>
    <a href="../../releases/latest/download/Montage-Linux-x64.rpm"><img src="docs/assets/dl-linux-rpm.svg" width="228" alt="Download for Linux Fedora and RHEL (.rpm)" /></a>
  </p>

  <p>
    <sub>FFmpeg bundled · Works offline · MIT License · <a href="../../releases/latest">All releases &amp; notes</a></sub>
  </p>

  <p>
    <a href="#overview--intended-audience">Overview</a> &nbsp;·&nbsp;
    <a href="#features">Features</a> &nbsp;·&nbsp;
    <a href="#quick-guide">Quick Guide</a> &nbsp;·&nbsp;
    <a href="#keyboard-shortcuts">Shortcuts</a> &nbsp;·&nbsp;
    <a href="#edit-with-claude-mcp">Edit with Claude</a> &nbsp;·&nbsp;
    <a href="#install-notes">Install Notes</a> &nbsp;·&nbsp;
    <a href="#build-from-source">Build from Source</a>
  </p>
</div>

---

## Overview & Intended Audience

Montage is a lightweight desktop video and audio editor built specifically for **low-spec or older computers** and **casual, everyday users** rather than professional video editors.

Standard nonlinear editing suites typically require high memory capacity, dedicated GPU hardware, multi-gigabyte installations, and complex workflows. For routine tasks—such as trimming screen recordings, removing unwanted segments, cropping aspect ratios, adding simple titles or shapes, or joining clips with crossfades—those requirements introduce unnecessary friction and poor performance on modest machines.

Montage intentionally limits its scope to practical, everyday operations:

- **Suited for modest hardware:** designed to run on entry-level laptops and older desktops without requiring a dedicated graphics card or heavy background rendering.
- **Accessible for non-editors:** provides a direct, uncluttered interface focused on essential actions (cut, trim, crop, text, shapes, fades, crossfades, and export) rather than studio-grade color grading or VFX pipelines.
- **Low-overhead exporting:** defaults to lossless stream copy (`-c copy`) when cutting or trimming a file, avoiding CPU-intensive re-encoding and preserving the input file's original resolution, frame rate, codec, and bitrate.

## Features

- **Fast cut, split & trim** — drag clip edges, cut with the Razor tool (`C`), or split at the playhead (`S`) with magnetic edge snapping (`N`)
- **Lossless same-as-input export** — removes deleted sections with FFmpeg stream copy (`-c copy`) when no filters are applied, preserving original quality, bitrate, and container
- **Automatic source matching** — when visual crop, scaling, titles, shapes, crossfades, or audio fades require re-encoding, Montage automatically matches the input resolution, frame rate, video bitrate, audio bitrate, and sample rate
- **One-click gap closing** — remove empty gaps left behind after deleting middle sections straight from the Export dialog
- **Text layers & preset shapes** — add multi-line titles (`T`) with visual style presets and 7 customizable shapes (rectangle, circle, triangle, arrow, star, line, pill), movable and resizable directly on the preview
- **Fades & crossfades** — apply opacity and fade-in / fade-out ramps on video, still images, text, shapes, and audio, plus smooth crossfades between adjacent clips
- **Visual crop & framing** — interactive crop handles on the preview with aspect presets (`16:9`, `9:16`, `1:1`, `4:3`, `4:5`), `Shift`-drag aspect-ratio lock, scale, Fit, Fill, and Center
- **Multi-track timeline** — up to 5 video tracks and 5 audio tracks, with still image support (`PNG`, `JPG`, `WebP`, `BMP`, `GIF`), filmstrip thumbnails, waveforms, and linked audio/video editing (`Alt`-drag to move one side, or unlink in the Inspector)
- **Audio controls** — per-clip volume (`0–200%`), fade-in / fade-out ramps, and per-track mute/hide
- **Custom format export** — convert to `MP4`, `MOV`, `MKV` (H.264), `WebM` (VP9), or audio-only `MP3` / `WAV`
- **Automatic preview proxies** — formats Chromium cannot decode natively (such as older AVI or ProRes files) automatically generate a low-res preview proxy while always exporting from the original source file
- **Offline & private** — works 100% locally with full undo/redo history and `.montage` project files
- **Update notifications** — checks GitHub Releases automatically on launch and notifies when a newer version is available
- **Edit with Claude (MCP)** — a built-in [MCP server](mcp/README.md) lets Claude open Montage and cut, title, reframe, review frames, and export while you watch — every edit undoable

## Quick Guide

### 1. Import media
Click **+ Import** (`Ctrl+I`), double-click the Media panel, or drag and drop video, image, or audio files onto the window or timeline. The first video added sets the project resolution and frame rate automatically.

### 2. Cut, trim & remove unwanted seconds
- **Trim ends:** drag the left or right edge of any clip on the timeline.
- **Cut out a middle section:** place the playhead at the start and end of the unwanted part, press `S` at each point (or click with the Razor tool `C`), select the unwanted piece, and press `Delete`.
- Drag the remaining clips together, or click **Close gaps** inside the Export dialog to slide them together automatically.

### 3. Add text, shapes, fades & crop *(optional)*
- Click **Text** (`T`) or **Shape** in the timeline toolbar to place an overlay on a free video track above your footage, then style it in the Inspector or drag/resize it directly on the preview.
- Select any video, image, text, shape, or audio clip to adjust **Opacity**, **Fade in / Fade out**, **Crossfade**, **Volume**, or **Crop**.

### 4. Export
Click **Export** (`Ctrl+E`):
- **Same as input *(default)*** — uses **Stream copy (lossless)** whenever you only cut or trimmed a file, keeping identical quality and bitrate in seconds. If you applied a crop, transform, title, shape, fade, crossfade, or combined multiple files, it automatically re-encodes at your source resolution, frame rate, and bitrate. Toggle **Frame-exact cuts** if you prefer frame-precise re-encoding over keyframe-aligned stream copy.
- **Custom** — pick a specific container (`MP4`, `MOV`, `MKV`, `WebM`, `MP3`, `WAV`) and quality level (`High`, `Standard`, `Small`).

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `Space` | Play / pause |
| `←` / `→` | Previous / next frame |
| `Shift + ←` / `→` | Jump 1 second back / forward |
| `↑` / `↓` | Jump to previous / next cut |
| `Home` / `End` | Go to timeline start / end |
| `S` | Split at playhead |
| `T` | Add text layer |
| `V` / `C` | Select tool / Razor tool |
| `N` | Toggle snapping |
| `Shift + Drag` | Keep aspect ratio while resizing or cropping |
| `R` | Toggle aspect-ratio lock on selected shape |
| `Delete` / `Backspace` | Delete selected clip(s) |
| `Alt + Drag` | Move or trim one side of a linked clip |
| `Ctrl + Wheel` / `+` / `-` | Zoom timeline (`\` to fit) |
| `Ctrl + Z` / `Ctrl + Y` | Undo / redo |
| `Ctrl + S` / `Ctrl + O` | Save / open project |
| `Ctrl + E` | Open Export dialog |

## Edit with Claude (MCP)

Montage ships with an [MCP](https://modelcontextprotocol.io) server, so Claude can drive the app for you. It can import footage, remove silences, cut and trim, add titles and shapes, reframe for vertical, look at rendered frames, and export. You watch it happen live in the window, and `Ctrl+Z` undoes any step.

```bash
npm install
# Claude Code: already configured in this repo via .mcp.json
# Claude Code, any folder:
claude mcp add --scope user --transport stdio montage -- node /path/to/montage/mcp/server.js
```

For Claude Desktop, add the server to `claude_desktop_config.json`. Setup, the tool list, and the security model are in **[mcp/README.md](mcp/README.md)**.

## Install Notes

- **Windows 10 / 11 (x64 & ARM64):** run `Montage-Windows-Setup.exe` (no Administrator privileges required) or launch `Montage-Windows-Portable.exe` directly without installing.
  - *If Windows SmartScreen shows "Windows protected your PC" / "Unknown publisher":* click **More info** → **Run anyway**.
- **macOS (Apple Silicon & Intel):** open `Montage-macOS-arm64.dmg` (M1–M4) or `Montage-macOS-x64.dmg` (Intel) and drag **Montage** into Applications.
  - *If macOS blocks opening ("unidentified developer" or "cannot be verified"):* right-click **Montage** in Applications → **Open** → **Open** (or go to **System Settings → Privacy & Security → Open Anyway**). If macOS says the app is damaged, run `xattr -cr /Applications/Montage.app` in Terminal.
- **Linux (x64):**
  - AppImage: `chmod +x Montage-Linux-x64.AppImage && ./Montage-Linux-x64.AppImage` *(if your distro blocks AppImage sandboxing, run with `--no-sandbox` or install `libfuse2`)*
  - Debian / Ubuntu: `sudo apt install ./Montage-Linux-x64.deb`
  - Fedora / RHEL: `sudo dnf install ./Montage-Linux-x64.rpm`

## Build from Source

Requires [Node.js](https://nodejs.org/) v18 or newer.

```bash
git clone https://github.com/Gasoil-Gfx/montage-by-studiogasoil.git
cd montage-by-studiogasoil
npm install
npm start
```

### Build installers locally

```bash
npm run dist           # Current OS (output in dist/)
npm run dist:win       # Windows Setup + Portable .exe (x64)
npm run dist:mac       # macOS .dmg + .zip
npm run dist:linux     # Linux .AppImage + .deb + .rpm
```

### Automated cross-platform releases

Pushing a version tag (for example `git tag v1.2.0 && git push origin v1.2.0`) runs [`.github/workflows/release.yml`](.github/workflows/release.yml) to build Windows, macOS (Apple Silicon & Intel), and Linux packages and attach them to a GitHub Release automatically.

## Project Structure

```text
main.js                       Electron main process: windows, dialogs, IPC
preload.js                    Context-isolated preload bridge (window.api)
electron/ffmpeg.js            FFprobe metadata, thumbnails, waveforms, proxies, export, silence/scene analysis
electron/automation.js        Opt-in local automation bridge (127.0.0.1 + token) used by the MCP server
src/                          Application UI, canvas timeline, preview player & exporter
src/js/automation.js          Automation commands, applied through the same store functions as the UI
mcp/                          Zero-dependency MCP server so Claude can drive Montage (see mcp/README.md)
docs/assets/                  README hero thumbnail and download button badges
build/                        Application icons (ICO & PNG)
.github/workflows/            CI checks and cross-platform release builds
```

## Contributing

Contributions are welcome! Whether it's fixing a bug, improving the UI, or adding support for a new workflow:

- Read the [Contributing Guide](CONTRIBUTING.md) to get set up locally
- Open a [Bug Report](../../issues/new?template=bug_report.md) or [Feature Request](../../issues/new?template=feature_request.md)
- Fork the repository and submit a Pull Request

Please follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE)

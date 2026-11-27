<div align="center">
  <img src="build/icon.png" alt="Montage" width="84" height="84" />
  <h1>Montage</h1>
  <p><strong>A fast, lightweight desktop app to quickly edit, crop, cut, and trim videos and audio.</strong></p>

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
    <a href="#quick-guide">Quick Guide</a> &nbsp;·&nbsp;
    <a href="#features">Features</a> &nbsp;·&nbsp;
    <a href="#keyboard-shortcuts">Shortcuts</a> &nbsp;·&nbsp;
    <a href="#install-notes">Install Notes</a> &nbsp;·&nbsp;
    <a href="#build-from-source">Build from Source</a>
  </p>
</div>

---

Montage is built for everyday edits where opening a heavy video suite is overkill: drop in a recording, cut out unwanted seconds, crop or reframe, adjust audio levels, and export immediately. By default, **Same as input** uses lossless stream copy (`-c copy`) so your output finishes in seconds and keeps the exact original resolution, frame rate, codec, and bitrate.

## Features

- **Fast cut, split & trim** — drag clip edges, cut with the Razor tool (`C`), or split at the playhead (`S`) with magnetic edge snapping (`N`)
- **Lossless same-as-input export** — removes deleted sections with FFmpeg stream copy (`-c copy`) when no filters are applied, preserving original quality, bitrate, and container
- **Automatic source matching** — when visual crop, scaling, audio fades, or multiple clips require re-encoding, Montage automatically matches the input resolution, frame rate, video bitrate, audio bitrate, and sample rate
- **One-click gap closing** — remove empty gaps left behind after deleting middle sections straight from the Export dialog
- **Visual crop & framing** — interactive crop handles on the preview with aspect presets (`16:9`, `9:16`, `1:1`, `4:3`, `4:5`), plus drag-to-position, scale, Fit, Fill, and Center
- **Multi-track timeline** — up to 5 video tracks and 5 audio tracks, with filmstrip thumbnails, waveforms, and linked audio/video editing (`Alt`-drag to move one side, or unlink in the Inspector)
- **Audio controls** — per-clip volume (`0–200%`), fade-in / fade-out ramps, and per-track mute/hide
- **Custom format export** — convert to `MP4`, `MOV`, `MKV` (H.264), `WebM` (VP9), or audio-only `MP3` / `WAV`
- **Automatic preview proxies** — formats Chromium cannot decode natively (such as older AVI or ProRes files) automatically generate a low-res preview proxy while always exporting from the original source file
- **Offline & private** — works 100% locally with full undo/redo history and `.montage` project files
- **Update notifications** — checks GitHub Releases automatically on launch and lets you know when a newer version is available

## Quick Guide

### 1. Import media
Click **+ Import** (`Ctrl+I`) or drag and drop video/audio files onto the window or timeline. The first video added sets the project resolution and frame rate automatically.

### 2. Cut, trim & remove unwanted seconds
- **Trim ends:** drag the left or right edge of any clip on the timeline.
- **Cut out a middle section:** place the playhead at the start and end of the unwanted part, press `S` at each point (or click with the Razor tool `C`), select the unwanted piece, and press `Delete`.
- Drag the remaining clips together, or click **Close gaps** inside the Export dialog to slide them together automatically.

### 3. Crop, resize & adjust audio *(optional)*
- Select a video clip and click **Edit crop on preview** in the Inspector, or choose an aspect preset (`16:9`, `9:16`, `1:1`, `4:3`, `4:5`). Drag directly on the preview to reposition.
- Select an audio clip to adjust volume (`0–200%`) and fade-in / fade-out durations.

### 4. Export
Click **Export** (`Ctrl+E`):
- **Same as input *(default)*** — uses **Stream copy (lossless)** whenever you only cut or trimmed a file, keeping identical quality and bitrate in seconds. If you applied a crop, transform, volume/fade change, or combined multiple files, it automatically re-encodes at your source resolution, frame rate, and bitrate. Toggle **Frame-exact cuts** if you prefer frame-precise re-encoding over keyframe-aligned stream copy.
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
| `V` / `C` | Select tool / Razor tool |
| `N` | Toggle snapping |
| `Delete` / `Backspace` | Delete selected clip(s) |
| `Alt + Drag` | Move or trim one side of a linked clip |
| `Ctrl + Wheel` / `+` / `-` | Zoom timeline (`\` to fit) |
| `Ctrl + Z` / `Ctrl + Y` | Undo / redo |
| `Ctrl + S` / `Ctrl + O` | Save / open project |
| `Ctrl + E` | Open Export dialog |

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

Pushing a version tag (for example `git tag v1.0.0 && git push origin v1.0.0`) runs [`.github/workflows/release.yml`](.github/workflows/release.yml) to build Windows, macOS (Apple Silicon & Intel), and Linux packages and attach them to a GitHub Release automatically.

## Project Structure

```text
main.js                       Electron main process: windows, dialogs, IPC
preload.js                    Context-isolated preload bridge (window.api)
electron/ffmpeg.js            FFprobe metadata, thumbnails, waveforms, proxies, export
src/                          Application UI, canvas timeline, preview player & exporter
docs/assets/                  Download button badges for README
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

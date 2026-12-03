#!/usr/bin/env node
// Montage MCP server — lets Claude (Claude Desktop, Claude Code, or any MCP client) open Montage
// and edit projects in it. Zero dependencies: run it with plain Node 18+.
//
//   node mcp/server.js
//
// See mcp/README.md for client configuration.
'use strict';

const path = require('path');
const { McpServer } = require('./lib/protocol');
const { Bridge } = require('./lib/bridge');
const { buildTools } = require('./lib/tools');

const repoRoot = path.resolve(__dirname, '..');
const pkg = require(path.join(repoRoot, 'package.json'));
const log = msg => process.stderr.write(`[montage-mcp] ${msg}\n`);

const INSTRUCTIONS = `Montage is a desktop video editor (Electron + FFmpeg) running on the user's computer. These tools drive the real app window, so the user watches every edit live and can undo any of them with Ctrl+Z.

Typical workflow:
1. status — starts or connects to Montage and shows the open project.
2. new_project (or open_project), then import_media with absolute paths.
3. add_clip / delete_range / split_clips / trim_clip / move_clip to build the cut; add_text and add_shape for titles and graphics; set_clip_properties for crop, framing, fades and volume.
4. capture_frames to look at the result before you report back. get_project returns exact clip ids and times.
5. save_project, then export_video (mode "auto" keeps the original quality and is lossless when possible).

Notes: all times are seconds on the timeline, unless a parameter says "source". Each editing call is one undo step. Do not pass discard_changes or overwrite without the user's go-ahead, because those destroy work. To remove silences, use analyze_media with clip_id and silence: true, then pass the timeline ranges to delete_range (keep a little padding around speech).`;

const bridge = new Bridge({ repoRoot, log });
const server = new McpServer({
  info: { name: 'montage', title: 'Montage video editor', version: pkg.version },
  instructions: INSTRUCTIONS,
  tools: buildTools(bridge),
  log,
});

process.on('unhandledRejection', err => log(`unhandled: ${err && err.stack || err}`));
server.start();
log(`ready (Montage ${pkg.version}, repo ${repoRoot})`);

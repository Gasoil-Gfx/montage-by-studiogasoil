#!/usr/bin/env node
// End-to-end check of the Montage MCP server: launches Montage through the MCP server (exactly as Claude
// would), builds a small edit on generated test media, captures frames, saves, exports, verifies, quits.
//
//   npm run mcp:test            (Montage must be closed first — the test drives its own window)
//
// Frames and exports are written to a temp folder that is printed at the end.
'use strict';

const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const repo = path.resolve(__dirname, '..', '..');
const ffmpeg = (() => { try { return require(path.join(repo, 'node_modules', 'ffmpeg-static')); } catch { return 'ffmpeg'; } })();
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'montage-mcp-e2e-'));

// ---------- tiny MCP client over stdio ----------
class Client {
  constructor() {
    this.proc = spawn(process.execPath, [path.join(repo, 'mcp', 'server.js')], { stdio: ['pipe', 'pipe', 'inherit'] });
    this.pending = new Map();
    this.seq = 0;
    let buf = '';
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.id !== undefined && this.pending.has(msg.id)) {
          const p = this.pending.get(msg.id); this.pending.delete(msg.id);
          msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
        }
      }
    });
  }
  request(method, params) {
    const id = ++this.seq;
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  notify(method, params) { this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n'); }
  async tool(name, args = {}) {
    const r = await this.request('tools/call', { name, arguments: args });
    const texts = r.content.filter(c => c.type === 'text').map(c => c.text);
    if (r.isError) throw new Error(`${name}: ${texts.join(' ')}`);
    let data = null;
    try { data = JSON.parse(texts[0]); } catch { data = texts[0]; }
    return { data, content: r.content };
  }
  close() { this.proc.stdin.end(); }
}

// ---------- test media ----------
function makeMedia() {
  const run = args => execFileSync(ffmpeg, ['-v', 'error', '-y', ...args]);
  const a = path.join(out, 'interview.mp4');
  run(['-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=10', '-f', 'lavfi', '-i', 'sine=f=440:d=3',
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=3', '-f', 'lavfi', '-i', 'sine=f=440:d=4',
    '-filter_complex', '[1:a]aformat=sample_rates=48000:channel_layouts=mono[x];[3:a]aformat=sample_rates=48000:channel_layouts=mono[z];[x][2:a][z]concat=n=3:v=0:a=1[a]',
    '-map', '0:v', '-map', '[a]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', '-c:a', 'aac', a]);
  const b = path.join(out, 'broll.mp4');
  run(['-f', 'lavfi', '-i', 'smptebars=s=1280x720:r=30:d=6', '-f', 'lavfi', '-i', 'sine=f=660:d=6',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', '-c:a', 'aac', '-shortest', b]);
  const logo = path.join(out, 'logo.png');
  run(['-f', 'lavfi', '-i', 'mandelbrot=s=400x400', '-frames:v', '1', logo]);
  return { a, b, logo };
}

// ---------- run ----------
let failures = 0;
async function step(name, fn) {
  try { const r = await fn(); console.log(`  ✓ ${name}${r ? ` — ${r}` : ''}`); }
  catch (err) { failures++; console.log(`  ✗ ${name}\n      ${err.message}`); }
}
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
const near = (a, b, tol = 0.05) => Math.abs(a - b) <= tol;

(async () => {
  console.log(`Montage MCP end-to-end test\n  output: ${out}`);
  const media = makeMedia();
  const c = new Client();
  const init = await c.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'montage-e2e', version: '1' } });
  c.notify('notifications/initialized');
  const { tools } = await c.request('tools/list', {});
  console.log(`  server ${init.serverInfo.name} ${init.serverInfo.version}, protocol ${init.protocolVersion}, ${tools.length} tools`);

  const pre = await c.tool('status', { launch: false });
  if (pre.data.running) {
    console.log('  Montage is already running. Close it (save your work) and run the test again.');
    c.close();
    process.exit(2);
  }

  let ids = {};
  await step('status launches Montage', async () => {
    const { data } = await c.tool('status', {});
    assert(data.running && data.app.rendererReady, 'not running');
    return `v${data.app.version}, pid ${data.app.pid}`;
  });
  await step('new_project', async () => { await c.tool('new_project', { discard_changes: true }); });
  await step('import_media', async () => {
    const { data } = await c.tool('import_media', { paths: [media.a, media.b, media.logo, path.join(out, 'nope.mp4')] });
    assert(data.media.length === 3, `expected 3 media, got ${data.media.length}`);
    assert(data.errors.length === 1, 'missing file should be reported as an error');
    ids.a = data.media[0].id; ids.b = data.media[1].id; ids.logo = data.media[2].id;
  });
  await step('add_clip (append interview, then 2s of b-roll)', async () => {
    const r1 = await c.tool('add_clip', { media_id: ids.a });
    const r2 = await c.tool('add_clip', { media_id: ids.b, source_in: 1, source_out: 3 });
    ids.v1 = r1.data.clips.find(x => x.type === 'video').id;
    ids.a1 = r1.data.clips.find(x => x.type === 'audio').id;
    assert(near(r2.data.timeline_duration, 12), `duration ${r2.data.timeline_duration}`);
    return `timeline ${r2.data.timeline_duration}s`;
  });
  await step('project resolution follows first video', async () => {
    const { data } = await c.tool('get_project');
    assert(data.resolution.width === 1280 && data.resolution.height === 720, JSON.stringify(data.resolution));
    assert(data.clips.length === 4, `clips: ${data.clips.length}`);
  });
  await step('analyze_media finds the silence and maps it to the timeline', async () => {
    const { data } = await c.tool('analyze_media', { clip_id: ids.v1, silence: { noise_db: -40, min_duration: 0.5 } });
    assert(data.silences.length === 1, JSON.stringify(data.silences));
    const s = data.silences[0];
    assert(near(s.timeline_start, 3, 0.1) && near(s.timeline_end, 6, 0.1), JSON.stringify(s));
    ids.silence = [s.timeline_start + 0.1, s.timeline_end - 0.1];
    return `${s.timeline_start}–${s.timeline_end}s`;
  });
  await step('delete_range removes the silence with ripple', async () => {
    const { data } = await c.tool('delete_range', { ranges: [ids.silence] });
    assert(near(data.duration_after, data.duration_before - (ids.silence[1] - ids.silence[0]), 0.05), JSON.stringify(data));
    return `${data.duration_before}s → ${data.duration_after}s`;
  });
  await step('linked audio stayed in sync', async () => {
    const { data } = await c.tool('get_project');
    const v = data.clips.filter(x => x.type === 'video' && x.media_id === ids.a);
    const a = data.clips.filter(x => x.type === 'audio' && x.media_id === ids.a);
    assert(v.length === 2 && a.length === 2, `pieces v${v.length} a${a.length}`);
    for (let i = 0; i < 2; i++) assert(near(v[i].start, a[i].start, 0.001) && near(v[i].source_in, a[i].source_in, 0.001), 'A/V out of sync');
  });
  await step('split_clips + trim_clip + move_clip', async () => {
    const s = await c.tool('split_clips', { time: 1.5 });
    assert(s.data.new_clips.length === 2, 'expected linked split');
    const right = s.data.new_clips.find(x => x.type === 'video');
    const t = await c.tool('trim_clip', { clip_id: right.id, trim_end: 0.5 });
    assert(t.data.clips.length === 2, 'linked trim');
    const { data } = await c.tool('get_project');
    const broll = data.clips.find(x => x.type === 'video' && x.media_id === ids.b);
    const m = await c.tool('move_clip', { clip_id: broll.id, delta: 1 });
    assert(m.data.clips.every(x => x.start >= broll.start), 'move');
  });
  await step('close_gaps', async () => { const { data } = await c.tool('close_gaps'); assert(data.changed, 'expected a gap'); });
  await step('add_text with style + add_shape + image overlay', async () => {
    const t = await c.tool('add_text', { text: 'Montage × Claude', start: 0, duration: 3, properties: { style: 'Lime Tag', position: 'bottom', size: 64 } });
    assert(t.data.clip.track === 1, `text track ${t.data.clip.track}`);
    ids.text = t.data.clip.id;
    await c.tool('add_shape', { shape: 'arrow', start: 0.5, duration: 2, properties: { fill: '#ff3366', position: 'top-right', rotation: 20 } });
    const img = await c.tool('add_clip', { media_id: ids.logo, start: 4, duration: 2, track: 2 });
    await c.tool('set_clip_properties', { clip_ids: img.data.clips[0].id, properties: { scale: 0.3, x: 450, y: -200, fadeIn: 0.5 } });
  });
  await step('set_clip_properties validation rejects bad input', async () => {
    let threw = false;
    try { await c.tool('set_clip_properties', { clip_ids: ids.text, properties: { colour: '#fff' } }); } catch { threw = true; }
    assert(threw, 'unknown property should fail');
  });
  await step('capture_frames returns composited images', async () => {
    const r = await c.tool('capture_frames', { times: [1, 4.5], width: 640 });
    const imgs = r.content.filter(x => x.type === 'image');
    assert(imgs.length === 2, 'two images');
    imgs.forEach((im, i) => fs.writeFileSync(path.join(out, `frame-${i + 1}.jpg`), Buffer.from(im.data, 'base64')));
    const metas = r.content.filter(x => x.type === 'text').map(x => JSON.parse(x.text));
    assert(!metas.some(m => m.warning), metas.map(m => m.warning).join('; '));
    return `${metas.map(m => `${m.time}s:${m.visible_clips.length} layers`).join(', ')}`;
  });
  await step('history undo/redo', async () => {
    await c.tool('history', { action: 'undo' });
    await c.tool('history', { action: 'redo' });
  });
  const project = path.join(out, 'e2e.montage');
  await step('save_project', async () => {
    const { data } = await c.tool('save_project', { path: project });
    assert(fs.existsSync(project) && !data.unsaved_changes, 'saved');
  });
  await step('export_video dry run (auto)', async () => {
    const { data } = await c.tool('export_video', { dry_run: true });
    return `${data.method} → .${data.format}`;
  });
  await step('export_video custom mp4 and verify output', async () => {
    const file = path.join(out, 'edit.mp4');
    const { data } = await c.tool('export_video', { path: file, mode: 'custom', format: 'mp4', quality: 'small', wait_seconds: 120 });
    assert(data.job.status === 'done', JSON.stringify(data.job));
    assert(near(data.job.output.duration, data.duration, 0.15), `output ${data.job.output.duration}s vs timeline ${data.duration}s`);
    return `${data.job.output.width}x${data.job.output.height} ${data.job.output.duration}s in ${data.job.elapsed_seconds}s`;
  });
  await step('export refuses to overwrite without permission', async () => {
    let threw = false;
    try { await c.tool('export_video', { path: path.join(out, 'edit.mp4'), mode: 'custom', format: 'mp4' }); } catch { threw = true; }
    assert(threw, 'should refuse');
  });
  await step('lossless copy export of a plain cut', async () => {
    await c.tool('new_project', { discard_changes: true });
    const imp = await c.tool('import_media', { paths: [media.a], add_to_timeline: true });
    assert(imp.data.clips.length === 2, 'added');
    await c.tool('delete_range', { start: 2, end: 4 });
    const file = path.join(out, 'lossless.mp4');
    const { data } = await c.tool('export_video', { path: file, mode: 'copy', wait_seconds: 60 });
    assert(data.job.status === 'done' && data.method.startsWith('Stream copy'), JSON.stringify(data));
    return `${data.job.output.duration}s`;
  });
  await step('screenshot_app', async () => {
    const r = await c.tool('screenshot_app', { max_width: 1200 });
    const im = r.content.find(x => x.type === 'image');
    fs.writeFileSync(path.join(out, 'window.jpg'), Buffer.from(im.data, 'base64'));
  });
  await step('quit_app refuses with unsaved changes, then quits', async () => {
    let threw = false;
    try { await c.tool('quit_app'); } catch { threw = true; }
    assert(threw, 'should refuse');
    await c.tool('quit_app', { discard_changes: true });
  });

  c.close();
  console.log(`\n${failures ? `${failures} step(s) failed` : 'All steps passed'} — files in ${out}`);
  process.exit(failures ? 1 : 0);
})().catch(err => { console.error(err); process.exit(1); });

// All ffmpeg / ffprobe work lives here (main process only).
const { spawn, execFile } = require('child_process');
const { pathToFileURL } = require('url');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

function resolveBin(modName, fallback) {
  try {
    let p = require(modName);
    if (p && typeof p === 'object') p = p.path;
    if (p) {
      // Inside a packaged app the binaries are unpacked next to the asar archive.
      p = p.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
      if (fs.existsSync(p)) return p;
    }
  } catch { /* fall through to PATH */ }
  return fallback;
}

const FFMPEG = resolveBin('ffmpeg-static', 'ffmpeg');
const FFPROBE = resolveBin('ffprobe-static', 'ffprobe');

function parseRate(r) {
  if (!r) return 0;
  const [a, b] = String(r).split('/').map(Number);
  return b ? a / b : a;
}

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'bmp']);
const IMAGE_CODECS = new Set(['png', 'mjpeg', 'webp', 'bmp', 'tiff']);

function probe(file) {
  return new Promise((resolve, reject) => {
    execFile(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file],
      { maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
        if (err) return reject(new Error('Could not read this file'));
        let info;
        try { info = JSON.parse(stdout); } catch { return reject(new Error('Could not read this file')); }
        const streams = info.streams || [];
        const v = streams.find(s => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
        const a = streams.find(s => s.codec_type === 'audio');
        const ext = path.extname(file).slice(1).toLowerCase();
        const rawDur = parseFloat(info.format && info.format.duration) ||
          parseFloat(v && v.duration) || parseFloat(a && a.duration) || 0;
        const isImage = !!v && !a && (IMAGE_EXT.has(ext) || (IMAGE_CODECS.has(v.codec_name) && rawDur <= 0.1));
        const duration = isImage ? 5 : rawDur;
        if (!(v || a) || !(duration > 0)) return reject(new Error('Not a supported video, image, or audio file'));

        let width = v ? v.width : 0, height = v ? v.height : 0;
        let rot = v && v.tags && v.tags.rotate ? parseFloat(v.tags.rotate) : 0;
        const sd = v && (v.side_data_list || []).find(d => d.rotation !== undefined);
        if (sd) rot = parseFloat(sd.rotation) || 0;
        if (Math.abs(rot) % 180 === 90) [width, height] = [height, width];

        let fps = v && !isImage ? (parseRate(v.avg_frame_rate) || parseRate(v.r_frame_rate)) : 0;
        if (!(fps > 0 && fps <= 240)) fps = 30;

        const formatBitrate = isImage ? 0 : (parseInt(info.format && info.format.bit_rate, 10) || 0);
        const abitrate = parseInt(a && a.bit_rate, 10) || (!v ? formatBitrate : 0);
        const vbitrate = isImage ? 0 : (parseInt(v && v.bit_rate, 10) ||
          (v && formatBitrate ? Math.max(100000, formatBitrate - (abitrate || (a ? 128000 : 0))) : 0));
        const sampleRate = parseInt(a && a.sample_rate, 10) || 48000;
        const channels = parseInt(a && a.channels, 10) || 2;

        resolve({
          path: file,
          name: path.basename(file),
          url: pathToFileURL(file).href,
          ext,
          duration,
          isImage,
          hasVideo: !!v,
          hasAudio: !!a,
          width, height, fps,
          vcodec: v ? v.codec_name : null,
          acodec: a ? a.codec_name : null,
          vbitrate, abitrate, sampleRate, channels,
        });
      });
  });
}

function collect(bin, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { windowsHide: true });
    const chunks = [];
    let err = '';
    p.stdout.on('data', d => chunks.push(d));
    p.stderr.on('data', d => { err += d; if (err.length > 8000) err = err.slice(-4000); });
    p.on('error', reject);
    p.on('close', code => code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(err.trim() || `ffmpeg exited with ${code}`)));
  });
}

// A handful of small JPEG frames spread across the file, used as a filmstrip on the timeline.
async function thumbs(file, duration, count) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const t = duration * (i + 0.5) / count;
    try {
      const buf = await collect(FFMPEG, ['-v', 'error', '-ss', t.toFixed(3), '-i', file, '-frames:v', '1',
        '-vf', 'scale=-2:90', '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '6', 'pipe:1']);
      if (buf.length) out.push({ t, src: 'data:image/jpeg;base64,' + buf.toString('base64') });
    } catch { /* skip frame */ }
  }
  return out;
}

// Peak envelope: PEAK_RATE values per second, 0..255.
const PEAK_RATE = 50;
function peaks(file) {
  return new Promise((resolve, reject) => {
    const SR = 4000, bucket = SR / PEAK_RATE;
    const p = spawn(FFMPEG, ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(SR), '-f', 's16le', 'pipe:1'], { windowsHide: true });
    const result = [];
    let cur = 0, n = 0, left = null;
    p.stdout.on('data', chunk => {
      if (left) { chunk = Buffer.concat([left, chunk]); left = null; }
      const even = chunk.length & ~1;
      if (even < chunk.length) left = chunk.subarray(even);
      for (let i = 0; i < even; i += 2) {
        const v = Math.abs(chunk.readInt16LE(i));
        if (v > cur) cur = v;
        if (++n === bucket) { result.push(Math.min(255, Math.round(Math.sqrt(cur / 32768) * 255))); cur = 0; n = 0; }
      }
    });
    p.stderr.on('data', () => {});
    p.on('error', reject);
    p.on('close', () => { if (n) result.push(Math.min(255, Math.round(Math.sqrt(cur / 32768) * 255))); resolve({ rate: PEAK_RATE, data: Uint8Array.from(result) }); });
  });
}

// Low-res, seek-friendly copy for files Chromium can't decode (e.g. some MKV/AVI/ProRes).
async function proxy(file, hasVideo) {
  const dir = path.join(os.tmpdir(), 'montage-proxies');
  fs.mkdirSync(dir, { recursive: true });
  const st = fs.statSync(file);
  const key = crypto.createHash('sha1').update(file + st.size + st.mtimeMs).digest('hex').slice(0, 16);
  const out = path.join(dir, key + (hasVideo ? '.mp4' : '.m4a'));
  if (!fs.existsSync(out)) {
    const tmp = out + '.part' + (hasVideo ? '.mp4' : '.m4a');
    const args = hasVideo
      ? ['-y', '-v', 'error', '-i', file, '-vf', "scale=-2:'min(720,ih)'", '-c:v', 'libx264', '-preset', 'ultrafast',
         '-crf', '28', '-g', '15', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', tmp]
      : ['-y', '-v', 'error', '-i', file, '-vn', '-c:a', 'aac', '-b:a', '160k', tmp];
    await collect(FFMPEG, args);
    fs.renameSync(tmp, out);
  }
  return pathToFileURL(out).href;
}

// ---------- Export ----------

const even = v => Math.max(2, Math.round(v / 2) * 2);
const n3 = v => (Math.round(v * 1000) / 1000).toString();

// Must stay in sync with clipGeometry() in src/js/store.js.
function geometry(c, P) {
  const srcW = c.width, srcH = c.height, cr = c.crop;
  const sw = srcW * (1 - cr.l - cr.r), sh = srcH * (1 - cr.t - cr.b);
  const s = Math.min(P.width / sw, P.height / sh) * c.scale;
  const dw = sw * s, dh = sh * s;
  return {
    cx: Math.round(cr.l * srcW), cy: Math.round(cr.t * srcH),
    cw: Math.max(2, Math.round(sw)), ch: Math.max(2, Math.round(sh)),
    dw: even(dw), dh: even(dh),
    dx: Math.round((P.width - dw) / 2 + c.x), dy: Math.round((P.height - dh) / 2 + c.y),
  };
}

// ---------- motion (animated zoom / pan) ----------
// Mirrors easeValue()/transformAt() in src/js/store.js as an FFmpeg expression of source time T.
function easeExpr(u, kind) {
  switch (kind) {
    case 'linear': return `(${u})`;
    case 'ease-in': return `pow(${u},3)`;
    case 'ease-out': return `(1-pow(1-(${u}),3))`;
    default: return `if(lt(${u},0.5),4*pow(${u},3),1-pow(2-2*(${u}),3)/2)`;
  }
}
function motionExpr(keys, prop, T) {
  const v = k => n3(k[prop]);
  let expr = v(keys[keys.length - 1]);
  for (let i = keys.length - 2; i >= 0; i--) {
    const a = keys[i], b = keys[i + 1];
    const span = Math.max(1e-6, b.t - a.t);
    const u = `((${T})-${n3(a.t)})/${n3(span)}`;
    const seg = `${v(a)}+(${n3(b[prop] - a[prop])})*${easeExpr(u, a.ease)}`;
    expr = `if(lt(${T},${n3(b.t)}),${seg},${expr})`;
  }
  return `if(lt(${T},${n3(keys[0].t)}),${v(keys[0])},${expr})`;
}

const QUALITY = {
  high: { crf: 18, vp9: 24, preset: 'slow', ab: '320k' },
  standard: { crf: 22, vp9: 32, preset: 'medium', ab: '192k' },
  small: { crf: 28, vp9: 40, preset: 'fast', ab: '128k' },
};

const AUDIO_FORMATS = new Set(['mp3', 'wav', 'm4a', 'flac', 'ogg', 'opus']);
const FASTSTART_FORMATS = new Set(['mp4', 'mov', 'm4v', 'm4a']);
const escConcatPath = p => p.replace(/\\/g, '/').replace(/'/g, "'\\''");

function buildConcatList(filePath, segments) {
  const escaped = escConcatPath(filePath);
  const lines = ['ffconcat version 1.0'];
  for (const s of segments) {
    lines.push(`file '${escaped}'`);
    if (s.in > 0.001) lines.push(`inpoint ${n3(s.in)}`);
    lines.push(`outpoint ${n3(s.in + s.dur)}`);
  }
  return lines.join('\n') + '\n';
}

function buildCopyArgs(plan, outPath, listFile) {
  const cp = plan.copy;
  const args = ['-y', '-hide_banner', '-nostats', '-progress', 'pipe:1'];
  if (cp.segments.length === 1) {
    const seg = cp.segments[0];
    if (seg.in > 0.001) args.push('-ss', n3(seg.in));
    args.push('-i', cp.path);
    args.push('-t', n3(seg.dur));
  } else {
    args.push('-f', 'concat', '-safe', '0', '-i', listFile);
  }
  if (cp.hasVideo) args.push('-map', '0:v:0');
  if (cp.hasAudio) args.push('-map', '0:a:0');
  if (!cp.hasVideo) args.push('-vn');
  if (!cp.hasAudio) args.push('-an');
  args.push('-c', 'copy');
  if (cp.segments.length === 1) args.push('-avoid_negative_ts', 'make_zero');
  const ext = (cp.ext || path.extname(outPath).slice(1)).toLowerCase();
  if (FASTSTART_FORMATS.has(ext)) args.push('-movflags', '+faststart');
  args.push(outPath);
  return args;
}

function buildArgs(plan, outPath, extra = {}) {
  if (plan.mode === 'copy' && plan.copy) return buildCopyArgs(plan, outPath, extra.listFile);

  const P = { width: even(plan.project.width), height: even(plan.project.height), fps: plan.project.fps };
  const D = n3(plan.duration);
  const audioOnly = AUDIO_FORMATS.has(plan.format) || !plan.videoClips || plan.videoClips.length === 0;
  const matchSource = plan.quality === 'source' && plan.source;
  const q = QUALITY[plan.quality] || QUALITY.standard;
  const sr = (matchSource && plan.source.sampleRate) || 48000;
  const cl = (matchSource && plan.source.channels === 1) ? 'mono' : 'stereo';
  const dropAudio = !audioOnly && (!plan.audioClips || plan.audioClips.length === 0);

  const args = ['-y', '-hide_banner', '-nostats', '-progress', 'pipe:1'];
  let idx = 0;
  let baseIdx = -1;
  if (!audioOnly) {
    args.push('-f', 'lavfi', '-i', `color=c=black:s=${P.width}x${P.height}:r=${n3(P.fps)}:d=${D}`);
    baseIdx = idx++;
  }
  let silIdx = -1;
  if (!dropAudio) {
    args.push('-f', 'lavfi', '-t', D, '-i', `anullsrc=r=${sr}:cl=${cl}`);
    silIdx = idx++;
  }

  const vclips = audioOnly ? [] : plan.videoClips;
  const aclips = dropAudio ? [] : plan.audioClips;
  for (const c of vclips) {
    if (c.kind === 'text' || c.kind === 'shape') {
      const pngPath = (extra.pngPaths && extra.pngPaths.get(c)) || c.pngPath;
      args.push('-loop', '1', '-framerate', n3(P.fps), '-t', n3(c.dur), '-i', pngPath);
    } else if (c.isImage) {
      args.push('-loop', '1', '-framerate', n3(P.fps), '-t', n3(c.dur), '-i', c.path);
    } else {
      args.push('-ss', n3(c.in), '-t', n3(c.dur), '-i', c.path);
    }
    c.idx = idx++;
  }
  for (const c of aclips) {
    args.push('-ss', n3(c.in), '-t', n3(c.dur), '-i', c.path);
    c.idx = idx++;
  }

  const alphaChain = c => {
    const parts = [];
    const op = c.opacity !== undefined ? c.opacity : 1;
    if (op < 0.999) parts.push(`colorchannelmixer=aa=${n3(op)}`);
    if (c.fadeIn > 0) parts.push(`fade=t=in:st=0:d=${n3(c.fadeIn)}:alpha=1`);
    if (c.xfadeIn > 0) parts.push(`fade=t=in:st=0:d=${n3(c.xfadeIn)}:alpha=1`); // crossfade over the previous clip
    const base = c.fadeBase !== undefined ? c.fadeBase : c.dur; // a crossfade tail runs past the clip's own end
    if (c.fadeOut > 0) parts.push(`fade=t=out:st=${n3(Math.max(0, base - c.fadeOut))}:d=${n3(c.fadeOut)}:alpha=1`);
    return parts.length ? ',' + parts.join(',') : '';
  };

  // Freeze the last frame when a crossfade outlasts the outgoing clip's source.
  const hold = c => (c.hold > 0.001 && !c.isImage ? `tpad=stop_mode=clone:stop_duration=${n3(c.hold)},` : '');

  const f = [];
  if (!audioOnly) {
    let last = `[${baseIdx}:v]`;
    vclips.forEach((c, i) => {
      const S = n3(c.start), E = n3(c.start + c.dur + (c.hold > 0.001 && !c.isImage ? c.hold : 0));
      const af = alphaChain(c);
      if (c.kind === 'text' || c.kind === 'shape') {
        f.push(`[${c.idx}:v]setpts=PTS-STARTPTS,format=rgba${af},format=yuva420p,setpts=PTS+${S}/TB[v${i}]`);
        f.push(`${last}[v${i}]overlay=x=0:y=0:eof_action=pass:enable='between(t,${S},${E})'[o${i}]`);
      } else if (c.motion && c.motion.length) {
        // Animated zoom/pan ("camera" per clip). FFmpeg can't change a frame's size mid-stream, so the clip is laid out
        // at fit size on a transparent canvas and a per-frame `perspective` warp samples the visible region with
        // sub-pixel precision. Mirrors clipGeometry()/transformAt() in src/js/store.js.
        const g = geometry(c, P);
        const srcW = c.width * (1 - c.crop.l - c.crop.r), srcH = c.height * (1 - c.crop.t - c.crop.b);
        const fit = Math.min(P.width / srcW, P.height / srcH);
        const FW = even(srcW * fit), FH = even(srcH * fit);
        const minZ = Math.min(...c.motion.map(k => k.scale));
        const m = Math.max(1, 1 / Math.max(0.05, minZ));
        const CW = even(P.width * m) + 4, CH = even(P.height * m) + 4; // ≥2px transparent border: outside stays empty
        const T = `((in-1)/${n3(P.fps)}+${n3(c.in)})`; // perspective's frame counter starts at 1
        const Z = `(${motionExpr(c.motion, 'scale', T)})`, X = `(${motionExpr(c.motion, 'x', T)})`, Y = `(${motionExpr(c.motion, 'y', T)})`;
        const sx = ox => `'${CW / 2}+(${ox}-${P.width / 2}-${X})/${Z}'`, sy = oy => `'${CH / 2}+(${oy}-${P.height / 2}-${Y})/${Z}'`;
        const persp = `perspective=x0=${sx(0)}:y0=${sy(0)}:x1=${sx(CW)}:y1=${sy(0)}:x2=${sx(0)}:y2=${sy(CH)}:x3=${sx(CW)}:y3=${sy(CH)}:interpolation=cubic:eval=frame`;
        const still = c.isImage ? '' : `fps=${n3(P.fps)},`;
        f.push(`[${c.idx}:v]setpts=PTS-STARTPTS,${hold(c)}${still}crop=${g.cw}:${g.ch}:${g.cx}:${g.cy},scale=${FW}:${FH}:flags=bicubic,setsar=1,format=rgba${af},format=yuva420p,` +
          `pad=${CW}:${CH}:${(CW - FW) / 2}:${(CH - FH) / 2}:color=black@0,${persp},crop=${even(P.width)}:${even(P.height)}:0:0,setpts=PTS+${S}/TB[v${i}]`);
        f.push(`${last}[v${i}]overlay=x=0:y=0:eof_action=pass:enable='between(t,${S},${E})'[o${i}]`);
      } else {
        const g = geometry(c, P);
        f.push(`[${c.idx}:v]setpts=PTS-STARTPTS,${hold(c)}crop=${g.cw}:${g.ch}:${g.cx}:${g.cy},scale=${g.dw}:${g.dh},setsar=1,format=rgba${af},format=yuva420p,setpts=PTS+${S}/TB[v${i}]`);
        f.push(`${last}[v${i}]overlay=x=${g.dx}:y=${g.dy}:eof_action=pass:enable='between(t,${S},${E})'[o${i}]`);
      }
      last = `[o${i}]`;
    });
    f.push(`${last}format=yuv420p[vout]`);
  }

  if (!dropAudio) {
    const labels = [`[${silIdx}:a]`];
    aclips.forEach((c, i) => {
      let s = `[${c.idx}:a]asetpts=PTS-STARTPTS,aresample=${sr},aformat=sample_fmts=fltp:channel_layouts=${cl},volume=${n3(c.volume)}`;
      if (c.fadeIn > 0) s += `,afade=t=in:st=0:d=${n3(c.fadeIn)}`;
      if (c.fadeOut > 0) s += `,afade=t=out:st=${n3(Math.max(0, c.dur - c.fadeOut))}:d=${n3(c.fadeOut)}`;
      s += `,adelay=${Math.round(c.start * 1000)}:all=1[a${i}]`;
      f.push(s);
      labels.push(`[a${i}]`);
    });
    if (labels.length === 1) f.push(`${labels[0]}anull[aout]`);
    else f.push(`${labels.join('')}amix=inputs=${labels.length}:duration=first:dropout_transition=0:normalize=0[aout]`);
  }

  args.push('-filter_complex', f.join(';'));
  if (!audioOnly) args.push('-map', '[vout]');
  else args.push('-vn');
  if (!dropAudio) args.push('-map', '[aout]');
  else args.push('-an');

  const srcVbr = matchSource && plan.source.vbitrate > 0 ? Math.max(100000, Math.round(plan.source.vbitrate)) : 0;
  const srcAbK = matchSource && plan.source.abitrate > 0 ? Math.round(plan.source.abitrate / 1000) : 0;
  const abFor = (def, max = 320) => srcAbK ? `${Math.max(32, Math.min(max, srcAbK))}k` : def;

  switch (plan.format) {
    case 'webm':
      if (!audioOnly) {
        if (srcVbr) args.push('-c:v', 'libvpx-vp9', '-b:v', String(srcVbr), '-row-mt', '1', '-deadline', 'good', '-cpu-used', '4', '-r', n3(P.fps));
        else args.push('-c:v', 'libvpx-vp9', '-crf', String(matchSource ? 24 : q.vp9), '-b:v', '0', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '4', '-r', n3(P.fps));
      }
      if (!dropAudio) args.push('-c:a', 'libopus', '-b:a', abFor('160k', 256));
      break;
    case 'mp3':
      args.push('-c:a', 'libmp3lame', '-b:a', abFor(q.ab, 320));
      break;
    case 'wav':
      args.push('-c:a', 'pcm_s16le');
      break;
    case 'm4a':
      args.push('-c:a', 'aac', '-b:a', abFor(q.ab, 320), '-movflags', '+faststart');
      break;
    case 'flac':
      args.push('-c:a', 'flac');
      break;
    case 'ogg':
    case 'opus':
      args.push('-c:a', 'libopus', '-b:a', abFor('160k', 256));
      break;
    default: // mp4 / mov / mkv
      if (!audioOnly) {
        if (srcVbr) {
          args.push('-c:v', 'libx264', '-preset', 'medium', '-b:v', String(srcVbr),
            '-maxrate', String(Math.round(srcVbr * 1.5)), '-bufsize', String(Math.round(srcVbr * 2)),
            '-pix_fmt', 'yuv420p', '-r', n3(P.fps));
        } else {
          args.push('-c:v', 'libx264', '-preset', matchSource ? 'medium' : q.preset,
            '-crf', String(matchSource ? 18 : q.crf), '-pix_fmt', 'yuv420p', '-r', n3(P.fps));
        }
      }
      if (!dropAudio) args.push('-c:a', 'aac', '-b:a', abFor('192k', 320));
      if (FASTSTART_FORMATS.has(plan.format) || !plan.format) args.push('-movflags', '+faststart');
  }
  args.push('-t', D, outPath);
  return args;
}

let current = null;

function runExport(plan, outPath, onProgress) {
  return new Promise(resolve => {
    const tempFiles = [];
    let listFile = null;
    const pngPaths = new Map();
    if (plan.mode === 'copy' && plan.copy && plan.copy.segments.length > 1) {
      listFile = path.join(os.tmpdir(), `montage-concat-${crypto.randomBytes(6).toString('hex')}.txt`);
      fs.writeFileSync(listFile, buildConcatList(plan.copy.path, plan.copy.segments), 'utf8');
      tempFiles.push(listFile);
    }
    if (plan.videoClips && plan.mode !== 'copy') {
      for (const c of plan.videoClips) {
        if ((c.kind === 'text' || c.kind === 'shape') && c.pngData) {
          const p = path.join(os.tmpdir(), `montage-gfx-${crypto.randomBytes(6).toString('hex')}.png`);
          fs.writeFileSync(p, Buffer.from(c.pngData, 'base64'));
          pngPaths.set(c, p);
          tempFiles.push(p);
        }
      }
    }
    const cleanup = () => {
      while (tempFiles.length) {
        const f = tempFiles.pop();
        try { fs.unlinkSync(f); } catch {}
      }
    };
    const args = buildArgs(plan, outPath, { listFile, pngPaths });
    // Animated clips make long filter graphs; Windows caps a command line at 32K characters,
    // so large graphs go to FFmpeg through a script file instead.
    const fi = args.indexOf('-filter_complex');
    if (fi >= 0 && args[fi + 1].length > 6000) {
      const script = path.join(os.tmpdir(), `montage-graph-${crypto.randomBytes(6).toString('hex')}.txt`);
      fs.writeFileSync(script, args[fi + 1], 'utf8');
      tempFiles.push(script);
      args.splice(fi, 2, '-filter_complex_script', script);
    }
    const p = spawn(FFMPEG, args, { windowsHide: true });
    current = p;
    let err = '', buf = '', canceled = false;
    p.cancel = () => { canceled = true; p.kill(); };
    p.stdout.on('data', d => {
      buf += d;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop();
      for (const line of lines) {
        const m = /^out_time_(?:us|ms)=(\d+)/.exec(line);
        if (m) onProgress(Math.min(1, Number(m[1]) / 1e6 / Math.max(0.001, plan.duration)));
      }
    });
    p.stderr.on('data', d => { err += d; if (err.length > 20000) err = err.slice(-8000); });
    p.on('error', e => { current = null; cleanup(); resolve({ ok: false, error: e.message }); });
    p.on('close', code => {
      current = null;
      cleanup();
      if (canceled) { try { fs.unlinkSync(outPath); } catch {} return resolve({ ok: false, canceled: true }); }
      if (code === 0) { onProgress(1); return resolve({ ok: true }); }
      const lines = err.trim().split(/\r?\n/).filter(Boolean);
      resolve({ ok: false, error: lines.slice(-6).join('\n') || `ffmpeg exited with code ${code}` });
    });
  });
}

function cancelExport() { if (current) current.cancel(); }
const isExporting = () => current !== null;

// ---------- Analysis (used by the automation bridge / MCP server) ----------

/** Run ffmpeg and resolve with its stderr (where the analysis filters log), rejecting on failure. */
function runForLog(args) {
  return new Promise((resolve, reject) => {
    const p = spawn(FFMPEG, args, { windowsHide: true });
    let err = '';
    p.stdout.on('data', () => {});
    p.stderr.on('data', d => { err += d; if (err.length > 64 * 1024 * 1024) err = err.slice(-32 * 1024 * 1024); });
    p.on('error', reject);
    p.on('close', code => code === 0 ? resolve(err) : reject(new Error(err.trim().split(/\r?\n/).slice(-4).join('\n') || `ffmpeg exited with ${code}`)));
  });
}

const MAX_EVENTS = 5000;
const r3 = v => Math.round(v * 1000) / 1000;

/**
 * Find silent stretches and audio levels.
 * noiseDb: threshold in dBFS (default -35), minDuration: shortest silence to report in seconds (default 0.5).
 */
async function detectSilence(file, { noiseDb = -35, minDuration = 0.5, duration = 0 } = {}) {
  const log = await runForLog(['-hide_banner', '-nostats', '-i', file, '-vn', '-sn', '-dn',
    '-af', `silencedetect=noise=${Number(noiseDb)}dB:d=${Number(minDuration)},volumedetect`, '-f', 'null', '-']);
  const silences = [];
  let open = null;
  for (const line of log.split(/\r?\n/)) {
    let m = /silence_start:\s*(-?[\d.]+)/.exec(line);
    if (m) { open = Math.max(0, parseFloat(m[1])); continue; }
    m = /silence_end:\s*([\d.]+)/.exec(line);
    if (m && open !== null) {
      const end = parseFloat(m[1]);
      if (silences.length < MAX_EVENTS) silences.push({ start: r3(open), end: r3(end), duration: r3(end - open) });
      open = null;
    }
  }
  if (open !== null && duration > open && silences.length < MAX_EVENTS) {
    silences.push({ start: r3(open), end: r3(duration), duration: r3(duration - open) });
  }
  const mean = /mean_volume:\s*(-?[\d.]+) dB/.exec(log);
  const max = /max_volume:\s*(-?[\d.]+) dB/.exec(log);
  return {
    silences,
    meanVolumeDb: mean ? parseFloat(mean[1]) : null,
    maxVolumeDb: max ? parseFloat(max[1]) : null,
  };
}

/** Timestamps where the picture changes sharply (hard cuts). threshold 0..1, default 0.3. */
async function detectScenes(file, { threshold = 0.3 } = {}) {
  const t = Math.min(0.95, Math.max(0.05, Number(threshold) || 0.3));
  const log = await runForLog(['-hide_banner', '-nostats', '-i', file, '-an', '-sn', '-dn',
    '-vf', `scale=320:-2,select='gt(scene\\,${t})',metadata=print:key=lavfi.scene_score`, '-f', 'null', '-']);
  const scenes = [];
  let pending = null;
  for (const line of log.split(/\r?\n/)) {
    const m = /pts_time:\s*([\d.]+)/.exec(line);
    if (m) { pending = parseFloat(m[1]); continue; }
    const s = /lavfi\.scene_score=([\d.]+)/.exec(line);
    if (s && pending !== null) {
      if (scenes.length < MAX_EVENTS) scenes.push({ time: r3(pending), score: r3(parseFloat(s[1])) });
      pending = null;
    }
  }
  return { scenes };
}

module.exports = {
  FFMPEG, FFPROBE, probe, thumbs, peaks, proxy, runExport, cancelExport, isExporting, buildArgs,
  detectSilence, detectScenes,
};

// Renderer side of the local automation bridge (electron/automation.js forwards calls here).
// Every editing command goes through the same store functions as the UI, so edits appear live,
// land on the undo stack as one step each, and are saved in ordinary .montage files.
import {
  state, emit, undo, redo, canUndo, canRedo, snapshot, pushUndo, undoDepth, rewindHistory, q, frame, totalDuration,
  clipById, clipEnd, mediaById, linkedOf, expandLinks, carveFor, splitClipGroup, addMediaClips,
  deleteClips, closeGaps, addTrack, removeTrack, addTextClip, addShapeClip, isGraphic, isStill,
  newProject, markClean, unlink, relinkSelection, clipAt, clampScale, MAX_TRACKS, EPS,
  hasMotion, transformAt, EASINGS, XFADE_MAX,
} from './store.js';
import { TEXT_FONTS, TEXT_STYLES, SHAPE_PRESETS } from './graphics.js';
import { importPaths } from './media.js';
import { analyzeSameAsInput, buildPlan, FORMATS } from './exporter.js';
import { fmtTC, setStatus, uid, clamp } from './util.js';

const r3 = v => Math.round(v * 1000) / 1000;
const MAX_TIME = 24 * 3600;

function fail(msg) { throw new Error(msg); }

// ---------- validation helpers ----------
function num(v, name, min = -Infinity, max = Infinity) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) fail(`${name} must be a number`);
  if (n < min || n > max) fail(`${name} must be between ${min} and ${max} (got ${n})`);
  return n;
}
const time = (v, name) => num(v, name, 0, MAX_TIME);
function bool(v, name) {
  if (typeof v === 'boolean') return v;
  if (v === 'true' || v === 1) return true;
  if (v === 'false' || v === 0) return false;
  fail(`${name} must be true or false`);
}
function color(v, name) {
  let s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (/^#[0-9a-f]{3}$/.test(s)) s = '#' + [...s.slice(1)].map(ch => ch + ch).join('');
  if (!/^#[0-9a-f]{6}$/.test(s)) fail(`${name} must be a hex color like "#ffcc00"`);
  return s;
}
function oneOf(v, name, list) {
  const s = String(v).toLowerCase();
  if (!list.includes(s)) fail(`${name} must be one of: ${list.join(', ')}`);
  return s;
}
function ids(v, name = 'clip_ids') {
  const list = Array.isArray(v) ? v : (typeof v === 'string' ? [v] : null);
  if (!list || !list.length) fail(`${name} must be a non-empty list of clip ids`);
  return list.map(String);
}
function getClip(id) {
  const c = clipById(String(id));
  if (!c) fail(`No clip with id "${id}". Call get_project to see current clip ids.`);
  return c;
}
function getMedia(id) {
  const m = mediaById(String(id));
  if (!m) fail(`No media with id "${id}". Call get_project (or import_media) to see media ids.`);
  return m;
}
function ensureTrack(type, idx) {
  if (!Number.isInteger(idx) || idx < 0 || idx >= MAX_TRACKS) fail(`track must be an integer from 0 to ${MAX_TRACKS - 1}`);
  while (state.tracks[type].length <= idx) state.tracks[type].push(type === 'video' ? { hidden: false } : { muted: false });
}

/**
 * Run one command's edits as exactly one undo step — even if store helpers inside it commit() on their own.
 * On error the project is restored, so a failed command never leaves a half-applied edit behind.
 */
function mutate(fn) {
  const before = snapshot();
  const depth = undoDepth();
  const selBefore = new Set(state.selection);
  const wasDirty = state.dirty;
  let result;
  try {
    result = fn();
  } catch (err) {
    const o = JSON.parse(before);
    state.project = o.project; state.tracks = o.tracks; state.clips = o.clips;
    state.selection = selBefore;
    rewindHistory(depth);
    if (!wasDirty) markClean();
    emit('all');
    throw err;
  }
  rewindHistory(depth);
  if (snapshot() !== before) pushUndo(before);
  return result;
}

let noteTimer = null;
function note(msg) {
  setStatus(`Claude · ${msg}`);
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => { if (!job || job.status !== 'running') setStatus(''); }, 6000);
}
function changed(selectIds) {
  if (selectIds) state.selection = new Set(selectIds.filter(id => clipById(id)));
  emit('tracks');
  emit('clips');
  emit('selection');
}

// ---------- descriptions ----------
const kindOf = c => (c.type === 'audio' ? 'audio' : (c.kind || 'media'));
const fontLabel = css => (TEXT_FONTS.find(([v]) => v === css) || [null, null])[1];
const SKIP_KEYS = new Set(['id', 'mediaId', 'type', 'track', 'start', 'in', 'out', 'linkId', 'kind']);

function describeClip(c) {
  const m = c.mediaId ? mediaById(c.mediaId) : null;
  const d = {
    id: c.id, type: c.type, kind: kindOf(c), track: c.track,
    start: r3(c.start), end: r3(clipEnd(c)), duration: r3(c.out - c.in),
  };
  if (m) { d.media_id = m.id; d.media_name = m.name; if (m.isImage) d.kind = 'image'; }
  if (!isStill(c)) { d.source_in = r3(c.in); d.source_out = r3(c.out); }
  if (c.linkId) {
    const others = linkedOf(c).filter(x => x !== c).map(x => x.id);
    if (others.length) d.linked_to = others;
  }
  const props = {};
  for (const [k, v] of Object.entries(c)) {
    if (SKIP_KEYS.has(k)) continue;
    if (typeof v === 'number') props[k] = r3(v);
    else if (k === 'crop' && v) props.crop = { l: r3(v.l), t: r3(v.t), r: r3(v.r), b: r3(v.b) };
    else props[k] = v;
  }
  if (c.kind === 'text') props.fontName = fontLabel(c.font) || 'custom';
  d.props = props;
  return d;
}

function describeMedia(m) {
  return {
    id: m.id, name: m.name, path: m.path,
    kind: m.isImage ? 'image' : (m.hasVideo ? 'video' : 'audio'),
    duration: r3(m.duration), hasVideo: !!m.hasVideo, hasAudio: !!m.hasAudio,
    ...(m.hasVideo ? { width: m.width, height: m.height, fps: r3(m.fps || 0) } : {}),
    vcodec: m.vcodec || null, acodec: m.acodec || null,
    missing: !!m.missing,
    clips_using: state.clips.filter(c => c.mediaId === m.id).length,
  };
}

function summary() {
  return {
    file: state.filePath,
    name: state.filePath ? state.filePath.split(/[\\/]/).pop().replace(/\.montage$/i, '') : 'Untitled',
    unsaved_changes: state.dirty,
    resolution: { width: state.project.width, height: state.project.height },
    fps: state.project.fps,
    duration: r3(totalDuration()),
    playhead: r3(state.playhead),
    tracks: { video: state.tracks.video.length, audio: state.tracks.audio.length, max_per_type: MAX_TRACKS },
    clip_count: state.clips.length,
    media_count: state.media.length,
    can_undo: canUndo(), can_redo: canRedo(),
    export: job ? jobInfo() : null,
  };
}

function projectDetail() {
  const order = { video: 0, audio: 1 };
  const clips = [...state.clips].sort((a, b) => order[a.type] - order[b.type] || a.track - b.track || a.start - b.start);
  return {
    ...summary(),
    track_list: {
      video: state.tracks.video.map((t, i) => ({ index: i, hidden: !!t.hidden, clips: clips.filter(c => c.type === 'video' && c.track === i).length })),
      audio: state.tracks.audio.map((t, i) => ({ index: i, muted: !!t.muted, clips: clips.filter(c => c.type === 'audio' && c.track === i).length })),
    },
    media: state.media.map(describeMedia),
    clips: clips.map(describeClip),
    selection: [...state.selection],
  };
}

// ---------- clip properties ----------
const VISUAL = ['opacity', 'fadeIn', 'fadeOut', 'x', 'y'];
const PROPS = {
  media: [...VISUAL, 'crop', 'cropAspect', 'scale', 'fit', 'motion', 'xfade'],
  image: [...VISUAL, 'crop', 'cropAspect', 'scale', 'fit', 'motion', 'xfade'],
  text: [...VISUAL, 'text', 'style', 'font', 'size', 'weight', 'bold', 'italic', 'align', 'color', 'strokeColor',
    'strokeWidth', 'shadow', 'bgEnabled', 'bgColor', 'bgOpacity', 'bgRadius', 'bgPadX', 'bgPadY', 'rotation', 'position'],
  shape: [...VISUAL, 'shape', 'w', 'h', 'fill', 'fillEnabled', 'strokeColor', 'strokeWidth', 'radius', 'rotation',
    'lockRatio', 'position', 'fullFrame'],
  audio: ['volume', 'fadeIn', 'fadeOut'],
};
const ASPECTS = { '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1, '4:3': 4 / 3, '4:5': 4 / 5, '3:4': 3 / 4, '21:9': 21 / 9 };

function resolveFont(v) {
  const s = String(v).trim();
  if (!s) fail('font must not be empty');
  const lower = s.toLowerCase();
  const hit = TEXT_FONTS.find(([css, label]) => css === s || label.toLowerCase() === lower) ||
    TEXT_FONTS.find(([, label]) => label.toLowerCase().startsWith(lower.split(/[\s(]/)[0]));
  return hit ? hit[0] : s; // unknown names are used as a CSS font-family (system fonts work)
}

function applyProps(c, props) {
  if (!props || typeof props !== 'object' || Array.isArray(props)) fail('properties must be an object');
  const kind = c.mediaId && mediaById(c.mediaId)?.isImage ? 'image' : kindOf(c);
  const allowed = PROPS[kind];
  const keys = Object.keys(props);
  const bad = keys.filter(k => !allowed.includes(k));
  if (bad.length) fail(`Unknown property for a ${kind} clip: ${bad.join(', ')}. Allowed: ${allowed.join(', ')}`);
  const P = state.project;

  if ('style' in props) {
    const st = TEXT_STYLES.find(s => s.name.toLowerCase() === String(props.style).toLowerCase());
    if (!st) fail(`Unknown text style "${props.style}". Styles: ${TEXT_STYLES.map(s => s.name).join(', ')}`);
    Object.assign(c, st.apply);
  }
  if ('shape' in props) {
    const p = SHAPE_PRESETS.find(s => s.id === String(props.shape).toLowerCase());
    if (!p) fail(`Unknown shape "${props.shape}". Shapes: ${SHAPE_PRESETS.map(s => s.id).join(', ')}`);
    c.shape = p.id;
    if (p.id === 'line' && c.h > 40) c.h = 16;
    else if (p.id !== 'line' && c.h <= 24) c.h = Math.round(p.h * (P.height / 1080));
  }

  for (const k of keys) {
    const v = props[k];
    switch (k) {
      case 'style': case 'shape': case 'fadeIn': case 'fadeOut': case 'fit': case 'position': case 'fullFrame': case 'cropAspect': case 'motion':
        break; // handled before / after this loop
      case 'opacity': c.opacity = num(v, k, 0, 1); break;
      case 'x': case 'y': c[k] = Math.round(num(v, k, -20000, 20000)); break;
      case 'scale': c.scale = clampScale(num(v, k, 0.05, 8)); break;
      case 'crop': {
        if (!v || typeof v !== 'object') fail('crop must be an object like {"l":0.1,"t":0,"r":0.1,"b":0} (fractions of the source)');
        const cr = { ...c.crop };
        for (const side of ['l', 't', 'r', 'b']) if (v[side] !== undefined) cr[side] = num(v[side], `crop.${side}`, 0, 0.95);
        if (cr.l + cr.r > 0.95 || cr.t + cr.b > 0.95) fail('crop leaves too little picture (l+r and t+b must each be ≤ 0.95)');
        c.crop = cr;
        break;
      }
      case 'text': c.text = String(v).slice(0, 5000); break;
      case 'font': c.font = resolveFont(v); break;
      case 'size': c.size = Math.round(num(v, k, 8, 1000)); break;
      case 'weight': c.weight = String(Math.round(num(v, k, 100, 900) / 100) * 100); break;
      case 'bold': c.weight = bool(v, k) ? '700' : '400'; break;
      case 'italic': case 'shadow': case 'bgEnabled': case 'fillEnabled': case 'lockRatio': c[k] = bool(v, k); break;
      case 'align': c.align = oneOf(v, k, ['left', 'center', 'right']); break;
      case 'color': case 'strokeColor': case 'bgColor': case 'fill': c[k] = color(v, k); break;
      case 'strokeWidth': c.strokeWidth = Math.round(num(v, k, 0, 64)); break;
      case 'bgOpacity': c.bgOpacity = num(v, k, 0, 1); break;
      case 'bgRadius': case 'bgPadX': case 'bgPadY': case 'radius': c[k] = Math.round(num(v, k, 0, 2000)); break;
      case 'rotation': c.rotation = num(v, k, -360, 360); break;
      case 'w': case 'h': c[k] = Math.round(num(v, k, 4, 20000)); break;
      case 'volume': c.volume = num(v, k, 0, 2); break;
      case 'xfade': {
        const d = num(v, k, 0, XFADE_MAX);
        if (d > 0) c.xfade = Math.min(d, c.out - c.in); else delete c.xfade;
        break;
      }
      default: fail(`Unsupported property ${k}`);
    }
  }

  if ('cropAspect' in props) {
    const m = mediaById(c.mediaId);
    const key = String(props.cropAspect).toLowerCase();
    if (key === 'free' || key === 'none') c.crop = { l: 0, t: 0, r: 0, b: 0 };
    else {
      const r = ASPECTS[key] || (/^\d+(\.\d+)?$/.test(key) ? Number(key) : 0);
      if (!(r > 0)) fail(`cropAspect must be one of free, ${Object.keys(ASPECTS).join(', ')} or a number (width/height)`);
      const srcR = m.width / m.height;
      if (srcR > r) { const w = r / srcR; c.crop = { l: (1 - w) / 2, r: (1 - w) / 2, t: 0, b: 0 }; }
      else { const h = srcR / r; c.crop = { l: 0, r: 0, t: (1 - h) / 2, b: (1 - h) / 2 }; }
    }
  }
  if ('fit' in props) {
    const mode = oneOf(props.fit, 'fit', ['fit', 'fill']);
    const m = mediaById(c.mediaId);
    const sw = m.width * (1 - c.crop.l - c.crop.r), sh = m.height * (1 - c.crop.t - c.crop.b);
    const fit = Math.min(P.width / sw, P.height / sh), fl = Math.max(P.width / sw, P.height / sh);
    c.scale = mode === 'fill' ? fl / fit : 1; c.x = 0; c.y = 0;
  }
  if ('motion' in props) applyMotion(c, props.motion);
  if ('fullFrame' in props && bool(props.fullFrame, 'fullFrame')) {
    c.w = P.width; c.h = P.height; c.x = 0; c.y = 0;
  }
  if ('position' in props) {
    const pos = oneOf(props.position, 'position',
      ['center', 'top', 'bottom', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right']);
    const dy = Math.round(P.height * 0.36), dx = Math.round(P.width * 0.3);
    c.x = pos.includes('left') ? -dx : pos.includes('right') ? dx : 0;
    c.y = pos.startsWith('top') ? -dy : pos.startsWith('bottom') ? dy : 0;
  }
  if ('fadeIn' in props || 'fadeOut' in props) {
    const dur = c.out - c.in;
    const fo = 'fadeOut' in props ? num(props.fadeOut, 'fadeOut', 0, MAX_TIME) : (c.fadeOut || 0);
    const fi = 'fadeIn' in props ? num(props.fadeIn, 'fadeIn', 0, MAX_TIME) : (c.fadeIn || 0);
    c.fadeIn = Math.min(fi, dur);
    c.fadeOut = Math.min(fo, Math.max(0, dur - c.fadeIn));
  }
}

/**
 * motion: null/[] removes the animation. Otherwise a list of keyframes, each
 *   { time (timeline s) | source_time, scale?, x?, y?, focus?: {x,y,w,h} (source pixels), padding?, ease? }.
 * `focus` zooms so that rectangle of the source fills the frame (centered on it, never showing past the edges).
 */
function applyMotion(c, motion) {
  if (motion === null || (Array.isArray(motion) && !motion.length)) {
    if (hasMotion(c)) { const t = transformAt(c, c.motion[0].t); Object.assign(c, { scale: t.scale, x: t.x, y: t.y }); }
    delete c.motion;
    return;
  }
  if (!Array.isArray(motion)) fail('motion must be a list of keyframes, or null to remove the animation');
  if (motion.length > 64) fail('At most 64 keyframes');
  const m = mediaById(c.mediaId);
  const P = state.project;
  const cr = c.crop;
  const srcW = m.width * (1 - cr.l - cr.r), srcH = m.height * (1 - cr.t - cr.b);
  const fit = Math.min(P.width / srcW, P.height / srcH);
  const keys = motion.map((k, i) => {
    if (!k || typeof k !== 'object') fail(`motion[${i}] must be an object`);
    const name = `motion[${i}]`;
    let t;
    if (k.source_time !== undefined) t = num(k.source_time, `${name}.source_time`, 0, MAX_TIME);
    else if (k.time !== undefined) t = c.in + (time(k.time, `${name}.time`) - c.start);
    else fail(`${name} needs time (timeline seconds) or source_time`);
    let scale = k.scale !== undefined ? num(k.scale, `${name}.scale`, 0.05, 20) : c.scale;
    let x = k.x !== undefined ? num(k.x, `${name}.x`, -40000, 40000) : c.x;
    let y = k.y !== undefined ? num(k.y, `${name}.y`, -40000, 40000) : c.y;
    if (k.focus !== undefined) {
      const f = k.focus;
      if (!f || typeof f !== 'object') fail(`${name}.focus must be {x, y, w, h} in source pixels`);
      const fx = num(f.x, `${name}.focus.x`, -1e5, 1e5), fy = num(f.y, `${name}.focus.y`, -1e5, 1e5);
      const fw = num(f.w, `${name}.focus.w`, 4, 1e5), fh = num(f.h, `${name}.focus.h`, 4, 1e5);
      const pad = k.padding !== undefined ? num(k.padding, `${name}.padding`, 0, 2) : 0.08;
      const total = Math.min(P.width / (fw * (1 + pad)), P.height / (fh * (1 + pad)));
      scale = Math.max(0.05, total / fit);
      const s = fit * scale, dw = srcW * s, dh = srcH * s;
      x = s * (srcW / 2 - (fx + fw / 2 - cr.l * m.width));
      y = s * (srcH / 2 - (fy + fh / 2 - cr.t * m.height));
      if (dw >= P.width) x = clamp(x, -(dw - P.width) / 2, (dw - P.width) / 2); else x = 0;
      if (dh >= P.height) y = clamp(y, -(dh - P.height) / 2, (dh - P.height) / 2); else y = 0;
    }
    const ease = k.ease !== undefined ? oneOf(k.ease, `${name}.ease`, EASINGS) : 'ease-in-out';
    return { t: Math.round(t * 1000) / 1000, scale: Math.round(scale * 10000) / 10000, x: Math.round(x), y: Math.round(y), ease };
  }).sort((a, b) => a.t - b.t);
  for (let i = 1; i < keys.length; i++) if (keys[i].t - keys[i - 1].t < 1e-3) fail('Two keyframes share the same time');
  c.motion = keys;
}

// ---------- timeline edits ----------
/** Split every clip that spans t (each solo), then re-link right-hand pieces that came from the same link group. */
function splitAll(t) {
  const targets = state.clips.filter(c => t > c.start + EPS && t < clipEnd(c) - EPS);
  const rightsByLink = new Map();
  const rights = [];
  for (const c of targets) {
    const [r] = splitClipGroup(c, t, true);
    if (!r) continue;
    rights.push(r);
    if (c.linkId) {
      if (!rightsByLink.has(c.linkId)) rightsByLink.set(c.linkId, []);
      rightsByLink.get(c.linkId).push(r);
    }
  }
  for (const rs of rightsByLink.values()) if (rs.length > 1) { const l = uid(); rs.forEach(r => (r.linkId = l)); }
  return rights;
}

function mergeRanges(ranges) {
  const list = ranges.map(([s, e]) => [q(s), q(e)]).filter(([s, e]) => e - s > EPS).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [s, e] of list) {
    if (out.length && s <= out[out.length - 1][1] + EPS) out[out.length - 1][1] = Math.max(out[out.length - 1][1], e);
    else out.push([s, e]);
  }
  return out;
}

// ---------- export job ----------
let job = null;
function jobInfo() {
  if (!job) return null;
  const end = job.finishedAt || performance.now();
  return {
    id: job.id, status: job.status, path: job.path, method: job.method, format: job.format,
    progress: r3(job.progress), elapsed_seconds: r3((end - job.startedAt) / 1000),
    duration: r3(job.duration),
    ...(job.error ? { error: job.error } : {}),
  };
}

const normPath = p => String(p).replace(/\\/g, '/').toLowerCase();
const extOf = p => { const m = /\.([^.\\/]+)$/.exec(p || ''); return m ? m[1].toLowerCase() : ''; };

function planExport(params) {
  if (!state.clips.length) fail('The timeline is empty — add clips first.');
  const missing = state.clips.filter(c => !isGraphic(c)).map(c => mediaById(c.mediaId)).filter(m => !m || m.missing);
  if (missing.length) fail('Some media files are missing — remove those clips first.');
  const info = analyzeSameAsInput();
  if (!info) fail('All tracks are hidden or muted — nothing to export.');
  const mode = oneOf(params.mode || 'auto', 'mode', ['auto', 'copy', 'match', 'custom']);
  const frameExact = params.frame_exact === undefined ? false : bool(params.frame_exact, 'frame_exact');
  const ref = info.ref || {};
  const source = { vbitrate: ref.vbitrate || 0, abitrate: ref.abitrate || 0, sampleRate: ref.sampleRate || 48000, channels: ref.channels || 2 };

  let ext, plan, method;
  if (mode === 'custom') {
    const f = FORMATS.find(x => x.id === String(params.format || '').toLowerCase());
    if (!f) fail(`format is required for custom mode: one of ${FORMATS.map(x => x.id).join(', ')}`);
    if (!info.hasVideo && !f.audio) fail('All video tracks are hidden — use an audio format (mp3, wav) or mode "auto".');
    if (!info.hasAudio && f.audio) fail('All audio tracks are muted — use a video format (mp4, mov, mkv, webm) or mode "auto".');
    const quality = oneOf(params.quality || 'standard', 'quality', ['high', 'standard', 'small']);
    ext = f.ext;
    method = `Re-encode (${f.label}, ${quality})`;
    plan = buildPlan(f.id, quality);
  } else if (mode === 'copy' || (mode === 'auto' && info.canCopy && !frameExact)) {
    if (!info.canCopy) fail(`Lossless stream copy is not possible: ${info.reason}.${info.hasGaps ? ' Pass close_gaps: true or call close_gaps first.' : ''}`);
    ext = info.srcExt;
    method = 'Stream copy (lossless)';
    plan = buildPlan(ext, 'source', { mode: 'copy', copy: info.copy });
  } else {
    ext = info.matchExt;
    method = 'Re-encode (match source)';
    plan = buildPlan(ext, 'source', { mode: 'match', source });
  }
  return { plan, ext, method, info };
}

async function startExport(params) {
  if (job && job.status === 'running') fail('An export is already running. Use export_status to follow it or cancel_export.');
  if (params.close_gaps !== undefined && bool(params.close_gaps, 'close_gaps')) { if (mutate(() => closeGaps())) emit('clips'); }
  const { plan, ext, method, info } = planExport(params);
  const dryRun = params.dry_run !== undefined && bool(params.dry_run, 'dry_run');
  const isAudioOut = !info.hasVideo || !!FORMATS.find(x => x.id === ext && x.audio);
  const result = {
    method, format: ext, duration: r3(plan.duration),
    resolution: !isAudioOut ? `${state.project.width}x${state.project.height}` : null,
    fps: !isAudioOut ? state.project.fps : null,
    has_video: !isAudioOut, has_audio: info.hasAudio,
    lossless_possible: info.canCopy, ...(info.canCopy ? {} : { reencode_reason: info.reason }),
  };
  if (dryRun) return { dry_run: true, ...result };

  let out = typeof params.path === 'string' ? params.path.trim() : '';
  if (!out) fail('path is required (absolute output file path)');
  if (!/^([a-zA-Z]:[\\/]|\\\\|\/)/.test(out)) fail('path must be absolute');
  const given = extOf(out.split(/[\\/]/).pop());
  if (!given) out = `${out}.${ext}`;
  else if (given !== ext) fail(`This export produces .${ext} but path ends in .${given}. Use a .${ext} path${params.mode === 'custom' ? '' : ' or mode "custom" with the format you want'}.`);
  const target = normPath(out);
  if (state.media.some(m => normPath(m.path) === target)) fail('Refusing to overwrite a source media file. Choose a different output path.');
  const overwrite = params.overwrite !== undefined && bool(params.overwrite, 'overwrite');
  if (!overwrite && await window.api.exists(out)) fail(`${out} already exists. Pass overwrite: true to replace it.`);

  const name = out.split(/[\\/]/).pop();
  job = { id: uid(), status: 'running', path: out, method, format: ext, progress: 0, duration: plan.duration, startedAt: performance.now() };
  const mine = job;
  const off = window.api.onExportProgress(p => {
    mine.progress = p;
    setStatus(`Claude · exporting ${name} — ${Math.floor(p * 100)}%`);
  });
  setStatus(`Claude · exporting ${name}…`);
  window.api.exportStart(plan, out).then(res => res, err => ({ ok: false, error: String(err && err.message || err) })).then(res => {
    off();
    mine.finishedAt = performance.now();
    if (res && res.ok) { mine.status = 'done'; mine.progress = 1; }
    else if (res && res.canceled) mine.status = 'canceled';
    else { mine.status = 'failed'; mine.error = (res && res.error) || 'Unknown error'; }
    setStatus(`Claude · export ${mine.status}: ${name}`);
    setTimeout(() => { if (job === mine) setStatus(''); }, 8000);
  });
  return { started: true, ...result, job: jobInfo() };
}

// ---------- command table ----------
function makeHandlers({ player, timeline, serialize, loadProject, seek }) {
  return {
    'project.summary': () => summary(),
    'project.get': () => projectDetail(),

    'project.new': ({ width, height, fps, discard_changes } = {}) => {
      if (state.dirty && !(discard_changes !== undefined && bool(discard_changes, 'discard_changes'))) {
        fail('The current project has unsaved changes. Save it first, or pass discard_changes: true.');
      }
      const w = width !== undefined ? Math.round(num(width, 'width', 16, 8192) / 2) * 2 : null;
      const h = height !== undefined ? Math.round(num(height, 'height', 16, 8192) / 2) * 2 : null;
      const f = fps !== undefined ? num(fps, 'fps', 1, 240) : null;
      if (player.playing) player.pause();
      newProject();
      player.purge();
      if (w || h || f) {
        if (w) state.project.width = w;
        if (h) state.project.height = h;
        if (f) state.project.fps = f;
        state.project.userSet = true;
        emit('project');
      }
      note('new project');
      return summary();
    },

    'project.open': async ({ path, discard_changes } = {}) => {
      if (typeof path !== 'string' || !path) fail('path is required');
      if (state.dirty && !(discard_changes !== undefined && bool(discard_changes, 'discard_changes'))) {
        fail('The current project has unsaved changes. Save it first, or pass discard_changes: true.');
      }
      if (!(await window.api.exists(path))) fail(`File not found: ${path}`);
      const r = await window.api.readProject(path);
      const missing = await loadProject(r);
      note(`opened ${path.split(/[\\/]/).pop()}`);
      return { ...summary(), missing_media: missing };
    },

    'project.save': async ({ path, overwrite } = {}) => {
      let target = typeof path === 'string' && path.trim() ? path.trim() : state.filePath;
      if (!target) fail('This project has never been saved — pass a path ending in .montage.');
      if (!/\.montage$/i.test(target)) target += '.montage';
      if (normPath(target) !== normPath(state.filePath || '') && await window.api.exists(target) &&
          !(overwrite !== undefined && bool(overwrite, 'overwrite'))) {
        fail(`${target} already exists. Pass overwrite: true to replace it.`);
      }
      const saved = await window.api.saveProject(serialize(), target);
      if (!saved) fail('Save failed');
      state.filePath = saved;
      markClean();
      note(`saved ${saved.split(/[\\/]/).pop()}`);
      return { saved: saved, ...summary() };
    },

    'project.settings': ({ width, height, fps } = {}) => {
      if (width === undefined && height === undefined && fps === undefined) fail('Pass width, height and/or fps');
      const w = width !== undefined ? Math.round(num(width, 'width', 16, 8192) / 2) * 2 : null;
      const h = height !== undefined ? Math.round(num(height, 'height', 16, 8192) / 2) * 2 : null;
      const f = fps !== undefined ? num(fps, 'fps', 1, 240) : null;
      mutate(() => {
        const P = state.project;
        if (w) P.width = w;
        if (h) P.height = h;
        if (f) P.fps = f;
        P.userSet = true;
      });
      emit('project');
      note('project settings');
      return summary();
    },

    'media.import': async ({ paths, add_to_timeline } = {}) => {
      const list = Array.isArray(paths) ? paths : (typeof paths === 'string' ? [paths] : null);
      if (!list || !list.length) fail('paths must be a non-empty list of absolute file paths');
      const errors = [];
      const added = await importPaths(list.map(String), errors);
      let created = [];
      if (add_to_timeline !== undefined && bool(add_to_timeline, 'add_to_timeline') && added.length) {
        created = mutate(() => {
          const out = [];
          for (const m of added) out.push(...addMediaClips(m, m.hasVideo ? 'video' : 'audio', 0, q(totalDuration())));
          return out;
        });
        changed(created.map(c => c.id));
      }
      note(`imported ${added.length} file(s)`);
      return { media: added.map(describeMedia), clips: created.map(describeClip), errors };
    },

    'media.get': ({ media_id } = {}) => describeMedia(getMedia(media_id)),

    'media.remove': ({ media_id } = {}) => {
      const m = getMedia(media_id);
      if (state.clips.some(c => c.mediaId === m.id)) fail('That media is used on the timeline — delete its clips first.');
      state.media = state.media.filter(x => x !== m);
      emit('media');
      return { removed: m.id };
    },

    'clip.add': ({ media_id, track_type, track, start, source_in, source_out, duration } = {}) => {
      const m = getMedia(media_id);
      if (m.missing) fail(`${m.name} is missing on disk`);
      const type = track_type !== undefined ? oneOf(track_type, 'track_type', ['video', 'audio']) : (m.hasVideo ? 'video' : 'audio');
      if (type === 'video' && !m.hasVideo) fail(`${m.name} has no video — use track_type "audio"`);
      if (type === 'audio' && !m.hasAudio) fail(`${m.name} has no audio`);
      const tr = track !== undefined ? num(track, 'track', 0, MAX_TRACKS - 1) : 0;
      if (!Number.isInteger(tr)) fail('track must be an integer');
      const s = start !== undefined ? time(start, 'start') : totalDuration();
      let range;
      if (m.isImage) {
        const d = duration !== undefined ? num(duration, 'duration', frame(), MAX_TIME) : m.duration;
        range = { in: 0, out: d };
      } else {
        const a = source_in !== undefined ? num(source_in, 'source_in', 0, m.duration) : 0;
        let b = source_out !== undefined ? num(source_out, 'source_out', 0, m.duration + 0.001) : m.duration;
        if (duration !== undefined) b = a + num(duration, 'duration', frame(), MAX_TIME);
        b = Math.min(b, m.duration);
        if (b - a < frame() - EPS) fail('The clip would be shorter than one frame — check source_in / source_out / duration');
        range = { in: a, out: b };
      }
      const created = mutate(() => {
        ensureTrack(type, tr);
        return addMediaClips(m, type, tr, s, range);
      });
      changed(created.map(c => c.id));
      note(`added ${m.name}`);
      return { clips: created.map(describeClip), timeline_duration: r3(totalDuration()) };
    },

    'clip.split': ({ time: t, clip_ids, include_linked } = {}) => {
      const at = q(time(t, 'time'));
      const rights = mutate(() => {
        if (clip_ids === undefined) {
          const r = splitAll(at);
          if (!r.length) fail(`No clip spans ${at}s`);
          return r;
        }
        const solo = include_linked !== undefined && !bool(include_linked, 'include_linked');
        const out = [];
        for (const id of ids(clip_ids)) {
          const c = getClip(id);
          out.push(...splitClipGroup(c, at, solo));
        }
        if (!out.length) fail(`None of those clips span ${at}s (cuts at a clip edge do nothing)`);
        return out;
      });
      changed(rights.map(r => r.id));
      note(`split at ${fmtTC(at, state.project.fps)}`);
      return { time: r3(at), new_clips: rights.map(describeClip) };
    },

    'timeline.cut': ({ start, end, ranges, ripple } = {}) => {
      let list;
      if (ranges !== undefined) {
        if (!Array.isArray(ranges) || !ranges.length) fail('ranges must be a non-empty list of [start, end] pairs or {start, end} objects');
        list = ranges.map((r, i) => {
          const s = Array.isArray(r) ? r[0] : r && r.start;
          const e = Array.isArray(r) ? r[1] : r && r.end;
          const a = time(s, `ranges[${i}].start`), b = time(e, `ranges[${i}].end`);
          if (b <= a) fail(`ranges[${i}]: end must be after start`);
          return [a, b];
        });
      } else {
        const a = time(start, 'start'), b = time(end, 'end');
        if (b <= a) fail('end must be after start');
        list = [[a, b]];
      }
      const doRipple = ripple === undefined ? true : bool(ripple, 'ripple');
      const merged = mergeRanges(list);
      const before = totalDuration();
      let removedClips = 0;
      mutate(() => {
        for (const [s, e] of [...merged].reverse()) {
          splitAll(s);
          splitAll(e);
          const n0 = state.clips.length;
          state.clips = state.clips.filter(c => !(c.start >= s - EPS && clipEnd(c) <= e + EPS));
          removedClips += n0 - state.clips.length;
          if (doRipple) for (const c of state.clips) if (c.start >= e - EPS) c.start = q(Math.max(0, c.start - (e - s)));
        }
        for (const id of [...state.selection]) if (!clipById(id)) state.selection.delete(id);
      });
      changed();
      const total = merged.reduce((a, [s, e]) => a + (e - s), 0);
      note(`cut ${merged.length} range(s), ${total.toFixed(2)}s`);
      return {
        ranges_cut: merged.map(([s, e]) => ({ start: r3(s), end: r3(e) })),
        rippled: doRipple, clip_pieces_removed: removedClips,
        duration_before: r3(before), duration_after: r3(totalDuration()),
      };
    },

    'clip.delete': ({ clip_ids, include_linked } = {}) => {
      const list = ids(clip_ids).map(id => getClip(id).id);
      const linked = include_linked === undefined ? true : bool(include_linked, 'include_linked');
      const set = linked ? expandLinks(list) : new Set(list);
      mutate(() => deleteClips(set));
      changed();
      note(`deleted ${set.size} clip(s)`);
      return { deleted: [...set], duration_after: r3(totalDuration()) };
    },

    'clip.move': ({ clip_id, start, delta, track, include_linked } = {}) => {
      const c = getClip(clip_id);
      const linked = include_linked === undefined ? true : bool(include_linked, 'include_linked');
      const targets = linked ? linkedOf(c) : [c];
      let dt = start !== undefined ? q(time(start, 'start')) - c.start : (delta !== undefined ? num(delta, 'delta', -MAX_TIME, MAX_TIME) : 0);
      const minStart = Math.min(...targets.map(t => t.start));
      if (minStart + dt < -EPS) fail(`That would move clips before 0s (earliest linked clip starts at ${r3(minStart)}s)`);
      dt = q(dt);
      let dTrack = 0;
      if (track !== undefined) {
        const tr = num(track, 'track', 0, MAX_TRACKS - 1);
        if (!Number.isInteger(tr)) fail('track must be an integer');
        dTrack = tr - c.track;
      }
      if (!dt && !dTrack) fail('Nothing to change — pass start, delta or track');
      mutate(() => {
        for (const t of targets) {
          t.start = q(Math.max(0, t.start + dt));
          if (t.type === c.type && dTrack) { ensureTrack(t.type, t.track + dTrack); t.track += dTrack; }
        }
        carveFor(targets);
      });
      changed(targets.map(t => t.id));
      note('moved clip');
      return { clips: targets.filter(t => clipById(t.id)).map(describeClip) };
    },

    'clip.trim': ({ clip_id, trim_start, trim_end, duration, include_linked } = {}) => {
      const c = getClip(clip_id);
      if (trim_start === undefined && trim_end === undefined && duration === undefined) fail('Pass trim_start, trim_end and/or duration');
      const linked = include_linked === undefined ? true : bool(include_linked, 'include_linked');
      const f = frame();
      let ts = trim_start !== undefined ? num(trim_start, 'trim_start', -MAX_TIME, MAX_TIME) : 0;
      let te = trim_end !== undefined ? num(trim_end, 'trim_end', -MAX_TIME, MAX_TIME) : 0;
      if (duration !== undefined) te = (c.out - c.in - ts) - num(duration, 'duration', f, MAX_TIME);
      ts = q(ts); te = q(te);
      const edgeMatch = (g, edge) => Math.abs((edge === 'left' ? g.start : clipEnd(g)) - (edge === 'left' ? c.start : clipEnd(c))) < EPS * 10;
      const group = linked ? linkedOf(c) : [c];
      const left = ts ? group.filter(g => edgeMatch(g, 'left')) : [];
      const right = te ? group.filter(g => edgeMatch(g, 'right')) : [];
      mutate(() => {
        for (const g of left) {
          const still = isStill(g);
          if (g.start + ts < -EPS) fail(`trim_start would move the clip before 0s`);
          if (!still && g.in + ts < -EPS) fail(`trim_start ${ts} extends past the beginning of the source (only ${r3(g.in)}s available)`);
          if ((g.out - g.in) - ts < f - EPS) fail('Trim would leave less than one frame');
          g.start = q(g.start + ts);
          if (still) { g.in = 0; g.out = Math.max(f, g.out - ts); } else g.in = Math.max(0, g.in + ts);
        }
        for (const g of right) {
          const still = isStill(g);
          if ((g.out - g.in) - te < f - EPS) fail('Trim would leave less than one frame');
          if (still) g.out = Math.max(f, g.out - te);
          else {
            const m = mediaById(g.mediaId);
            if (m && g.out - te > m.duration + 1e-3) fail(`trim_end extends past the end of the source (${r3(m.duration - g.out)}s available)`);
            g.out = Math.min(m ? m.duration : Infinity, g.out - te);
          }
        }
        const touched = [...new Set([...left, ...right])];
        for (const g of touched) {
          if (g.fadeIn !== undefined) {
            const d = g.out - g.in;
            g.fadeIn = Math.min(g.fadeIn || 0, d); g.fadeOut = Math.min(g.fadeOut || 0, d - g.fadeIn);
          }
        }
        carveFor(touched);
      });
      const touched = [...new Set([...left, ...right])];
      changed(touched.map(g => g.id));
      note('trimmed clip');
      return { clips: touched.filter(g => clipById(g.id)).map(describeClip) };
    },

    'clip.set': ({ clip_ids, clip_id, properties } = {}) => {
      const list = ids(clip_ids !== undefined ? clip_ids : clip_id).map(getClip);
      mutate(() => { for (const c of list) applyProps(c, properties); });
      emit('clipprops');
      note(`updated ${list.length} clip(s)`);
      return { clips: list.map(describeClip) };
    },

    'clip.add_text': ({ text, start, duration, track, properties } = {}) => {
      if (typeof text !== 'string' || !text.length) fail('text is required');
      const s = start !== undefined ? time(start, 'start') : state.playhead;
      const d = duration !== undefined ? num(duration, 'duration', frame(), MAX_TIME) : 5;
      let tr;
      if (track !== undefined) { tr = num(track, 'track', 0, MAX_TRACKS - 1); if (!Number.isInteger(tr)) fail('track must be an integer'); }
      if (properties !== undefined && (typeof properties !== 'object' || Array.isArray(properties))) fail('properties must be an object');
      const c = mutate(() => {
        if (tr !== undefined) ensureTrack('video', tr);
        const clip = addTextClip(s, { dur: d, track: tr });
        applyProps(clip, { ...(properties || {}), text });
        return clip;
      });
      changed([c.id]);
      note('added text');
      return { clip: describeClip(c) };
    },

    'clip.add_shape': ({ shape, start, duration, track, properties } = {}) => {
      const id = String(shape || 'rect').toLowerCase();
      if (!SHAPE_PRESETS.some(p => p.id === id)) fail(`Unknown shape "${shape}". Shapes: ${SHAPE_PRESETS.map(p => p.id).join(', ')}`);
      const s = start !== undefined ? time(start, 'start') : state.playhead;
      const d = duration !== undefined ? num(duration, 'duration', frame(), MAX_TIME) : 5;
      let tr;
      if (track !== undefined) { tr = num(track, 'track', 0, MAX_TRACKS - 1); if (!Number.isInteger(tr)) fail('track must be an integer'); }
      if (properties !== undefined && (typeof properties !== 'object' || Array.isArray(properties))) fail('properties must be an object');
      const c = mutate(() => {
        if (tr !== undefined) ensureTrack('video', tr);
        const clip = addShapeClip(id, s, { dur: d, track: tr });
        if (properties) applyProps(clip, properties);
        return clip;
      });
      changed([c.id]);
      note(`added ${id}`);
      return { clip: describeClip(c) };
    },

    'clip.link': ({ action, clip_ids } = {}) => {
      const a = oneOf(action, 'action', ['link', 'unlink']);
      const list = ids(clip_ids).map(getClip);
      if (a === 'unlink') {
        const withLink = list.filter(c => c.linkId);
        if (!withLink.length) fail('None of those clips are linked');
        mutate(() => { for (const c of withLink) for (const l of linkedOf(c)) l.linkId = null; });
      } else {
        const v = list.filter(c => c.type === 'video'), au = list.filter(c => c.type === 'audio');
        if (v.length !== 1 || au.length !== 1 || list.length !== 2) fail('Linking needs exactly one video clip and one audio clip');
        state.selection = new Set(list.map(c => c.id));
        mutate(() => relinkSelection());
      }
      changed(list.map(c => c.id));
      return { clips: list.map(describeClip) };
    },

    'timeline.close_gaps': () => {
      const before = totalDuration();
      const did = mutate(() => closeGaps());
      if (did) changed();
      note(did ? 'closed gaps' : 'no gaps');
      return { changed: did, duration_before: r3(before), duration_after: r3(totalDuration()) };
    },

    'tracks.manage': ({ action, type, index, hidden, muted } = {}) => {
      const a = oneOf(action, 'action', ['add', 'remove', 'set']);
      const ty = oneOf(type, 'type', ['video', 'audio']);
      if (a === 'add') {
        mutate(() => { if (!addTrack(ty)) fail(`Already at the maximum of ${MAX_TRACKS} ${ty} tracks`); });
      } else {
        const i = num(index, 'index', 0, state.tracks[ty].length - 1);
        if (!Number.isInteger(i)) fail('index must be an integer');
        if (a === 'remove') {
          mutate(() => { if (!removeTrack(ty, i)) fail('Only an empty track can be removed, and at least one must remain'); });
        } else {
          if (hidden === undefined && muted === undefined) fail('Pass hidden (video) or muted (audio)');
          mutate(() => {
            if (hidden !== undefined) { if (ty !== 'video') fail('hidden applies to video tracks'); state.tracks.video[i].hidden = bool(hidden, 'hidden'); }
            if (muted !== undefined) { if (ty !== 'audio') fail('muted applies to audio tracks'); state.tracks.audio[i].muted = bool(muted, 'muted'); }
          });
        }
      }
      changed();
      return { tracks: projectDetail().track_list };
    },

    'history.undo': ({ steps } = {}) => {
      const n = steps !== undefined ? num(steps, 'steps', 1, 100) : 1;
      let done = 0;
      for (; done < n && canUndo(); done++) undo();
      if (!done) fail('Nothing to undo');
      note(`undo ×${done}`);
      return { undone: done, ...summary() };
    },
    'history.redo': ({ steps } = {}) => {
      const n = steps !== undefined ? num(steps, 'steps', 1, 100) : 1;
      let done = 0;
      for (; done < n && canRedo(); done++) redo();
      if (!done) fail('Nothing to redo');
      note(`redo ×${done}`);
      return { redone: done, ...summary() };
    },

    'view.set': ({ time: t, select, zoom_to_fit } = {}) => {
      if (t !== undefined) seek(time(t, 'time'));
      if (select !== undefined) {
        const list = select === null || (Array.isArray(select) && !select.length) ? [] : ids(select, 'select').map(id => getClip(id).id);
        state.selection = new Set(list);
        emit('selection');
      }
      if (zoom_to_fit !== undefined && bool(zoom_to_fit, 'zoom_to_fit')) timeline.zoomToFit();
      return { playhead: r3(state.playhead), selection: [...state.selection] };
    },

    'frame.capture': async ({ time: t, times, width, quality } = {}) => {
      if (!state.clips.length) fail('The timeline is empty');
      const list = times !== undefined ? times : [t !== undefined ? t : state.playhead];
      if (!Array.isArray(list) || !list.length) fail('times must be a non-empty list of seconds');
      if (list.length > 12) fail('At most 12 frames per call');
      const P = state.project;
      const W = Math.max(2, Math.round(Math.min(P.width, width !== undefined ? num(width, 'width', 64, 1920) : 960) / 2) * 2);
      const H = Math.max(2, Math.round(W * P.height / P.width / 2) * 2);
      const qlt = quality !== undefined ? num(quality, 'quality', 0.3, 1) : 0.85;
      const last = Math.max(0, totalDuration() - frame());
      if (player.playing) player.pause();
      const frames = [];
      for (const raw of list) {
        seek(Math.min(time(raw, 'time'), last));
        const notReady = await player.waitForFrame(10000);
        const cv = document.createElement('canvas');
        cv.width = W; cv.height = H;
        player.composite(cv.getContext('2d'), W, H);
        const url = cv.toDataURL('image/jpeg', qlt);
        const visible = [];
        state.tracks.video.forEach((tr, i) => { const c = !tr.hidden && clipAt('video', i, state.playhead); if (c) visible.push(c.id); });
        frames.push({
          time: r3(state.playhead), timecode: fmtTC(state.playhead, P.fps), width: W, height: H,
          mimeType: 'image/jpeg', data: url.slice(url.indexOf(',') + 1), visible_clips: visible,
          ...(notReady.length ? { warning: `Frame not fully decoded for: ${notReady.join(', ')}` } : {}),
        });
      }
      player.requestDraw();
      return { frames };
    },

    'export.start': params => startExport(params || {}),
    'export.status': async ({ wait_seconds } = {}) => {
      if (!job) return { job: null };
      const wait = wait_seconds !== undefined ? num(wait_seconds, 'wait_seconds', 0, 300) : 0;
      const until = performance.now() + wait * 1000;
      while (job.status === 'running' && performance.now() < until) await new Promise(r => setTimeout(r, 250));
      return { job: jobInfo() };
    },
    'export.cancel': async () => {
      if (!job || job.status !== 'running') fail('No export is running');
      await window.api.exportCancel();
      return { canceling: true, job: jobInfo() };
    },

    'catalog': () => ({
      text_styles: TEXT_STYLES.map(s => s.name),
      fonts: TEXT_FONTS.map(([, label]) => label),
      shapes: SHAPE_PRESETS.map(s => s.id),
      export_formats: FORMATS.map(f => f.id),
      crop_aspects: ['free', ...Object.keys(ASPECTS)],
      properties: PROPS,
    }),
  };
}

export function installAutomation(ctx) {
  const handlers = makeHandlers(ctx);
  window.api.onAutomationCall(async ({ id, method, params }) => {
    let payload;
    try {
      const h = Object.prototype.hasOwnProperty.call(handlers, method) ? handlers[method] : null;
      if (!h) throw new Error(`Unknown command "${method}"`);
      payload = { ok: true, result: await h(params || {}) };
    } catch (err) {
      payload = { ok: false, error: String((err && err.message) || err) };
    }
    window.api.automationReply(id, payload);
  });
  window.api.automationReady();
}

import { uid, clamp } from './util.js';
import { TEXT_FONTS, shapePresetById } from './graphics.js';

export const MAX_TRACKS = 5;
export const EPS = 1e-6;

export const state = {
  project: { width: 1920, height: 1080, fps: 30, userSet: false },
  media: [],
  tracks: { video: [{ hidden: false }], audio: [{ muted: false }] },
  clips: [],
  playhead: 0,
  selection: new Set(),
  snap: true,
  tool: 'select',
  cropMode: false,
  filePath: null,
  dirty: false,
};

// ---------- events ----------
const listeners = new Set();
export const subscribe = fn => listeners.add(fn);
export function emit(what = 'all') { for (const l of listeners) l(what); }

// ---------- undo / redo ----------
const undoStack = [], redoStack = [];
export const snapshot = () => JSON.stringify({ project: state.project, tracks: state.tracks, clips: state.clips });

function setDirty(v) {
  if (state.dirty !== v) { state.dirty = v; window.api.setDirty(v); emit('dirty'); }
}
export const markClean = () => setDirty(false);

/** Call BEFORE mutating the project. */
export function commit() { pushUndo(snapshot()); }
export function pushUndo(snap) {
  undoStack.push(snap);
  if (undoStack.length > 300) undoStack.shift();
  redoStack.length = 0;
  setDirty(true);
}
function restore(s) {
  const o = JSON.parse(s);
  state.project = o.project;
  state.tracks = o.tracks;
  state.clips = o.clips;
  for (const id of [...state.selection]) if (!state.clips.some(c => c.id === id)) state.selection.delete(id);
  setDirty(true);
  emit('all');
}
export function undo() { if (undoStack.length) { redoStack.push(snapshot()); restore(undoStack.pop()); } }
export function redo() { if (redoStack.length) { undoStack.push(snapshot()); restore(redoStack.pop()); } }
export const canUndo = () => undoStack.length > 0;
export const canRedo = () => redoStack.length > 0;
export function resetHistory() { undoStack.length = 0; redoStack.length = 0; }

// ---------- helpers ----------
export const fps = () => state.project.fps;
export const q = t => Math.round(t * state.project.fps) / state.project.fps;
export const frame = () => 1 / state.project.fps;
export const clipDur = c => c.out - c.in;
export const clipEnd = c => c.start + c.out - c.in;
export const mediaById = id => (id ? state.media.find(m => m.id === id) : null);
export const clipById = id => state.clips.find(c => c.id === id);
export const isGraphic = c => !!c && (c.kind === 'text' || c.kind === 'shape');
export const isStill = c => {
  if (!c) return false;
  if (isGraphic(c)) return true;
  const m = mediaById(c.mediaId);
  return !!(m && m.isImage);
};
export function clipAlpha(c, t) {
  const local = t - c.start, dur = c.out - c.in;
  let a = c.opacity !== undefined ? c.opacity : 1;
  if (c.fadeIn > 0 && local < c.fadeIn) a *= clamp(local / c.fadeIn, 0, 1);
  if (c.fadeOut > 0 && local > dur - c.fadeOut) a *= clamp((dur - local) / c.fadeOut, 0, 1);
  return clamp(a, 0, 1);
}
export const totalDuration = () => state.clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0);
export const clipsOn = (type, track) => state.clips.filter(c => c.type === type && c.track === track);

export function clipAt(type, track, t) {
  return state.clips.find(c => c.type === type && c.track === track && t >= c.start - EPS && t < clipEnd(c) - EPS);
}
export function nextClipAfter(type, track, t) {
  let best = null;
  for (const c of state.clips) {
    if (c.type !== type || c.track !== track || c.start <= t + EPS) continue;
    if (!best || c.start < best.start) best = c;
  }
  return best;
}
export function linkedOf(c) {
  return c.linkId ? state.clips.filter(x => x.linkId === c.linkId) : [c];
}
export function expandLinks(ids) {
  const out = new Set(ids);
  for (const id of ids) {
    const c = clipById(id);
    if (c) for (const l of linkedOf(c)) out.add(l.id);
  }
  return out;
}
export function editPoints() {
  const s = new Set([0]);
  for (const c of state.clips) { s.add(q(c.start)); s.add(q(clipEnd(c))); }
  return [...s].sort((a, b) => a - b);
}
export function selectedClips(type) {
  return [...state.selection].map(clipById).filter(c => c && (!type || c.type === type));
}

// Must stay in sync with geometry() in electron/ffmpeg.js.
export function clipGeometry(c, srcW, srcH) {
  const P = state.project, cr = c.crop;
  const sx = cr.l * srcW, sy = cr.t * srcH;
  const sw = srcW * (1 - cr.l - cr.r), sh = srcH * (1 - cr.t - cr.b);
  const s = Math.min(P.width / sw, P.height / sh) * c.scale;
  const dw = sw * s, dh = sh * s;
  return { sx, sy, sw, sh, dx: (P.width - dw) / 2 + c.x, dy: (P.height - dh) / 2 + c.y, dw, dh };
}

// ---------- editing operations (callers commit() first) ----------

function newClip(media, type, track, start) {
  const c = {
    id: uid(), mediaId: media.id, type, track, start: q(start), in: 0, out: media.duration, linkId: null,
  };
  if (type === 'video') Object.assign(c, { kind: 'media', crop: { l: 0, t: 0, r: 0, b: 0 }, scale: 1, x: 0, y: 0, opacity: 1, fadeIn: 0, fadeOut: 0 });
  else Object.assign(c, { volume: 1, fadeIn: 0, fadeOut: 0 });
  return c;
}

/** Pick the lowest free video track over [start, start+dur), adding a new track above existing video if needed. */
export function pickVideoTrackForOverlay(start, dur) {
  const end = start + dur;
  const free = i => !state.clips.some(c => c.type === 'video' && c.track === i && c.start < end - EPS && clipEnd(c) > start + EPS);
  // Prefer placing overlays on a free track above any active clip (check from highest occupied + 1, or track 0 if empty).
  let topBusy = -1;
  for (let i = 0; i < state.tracks.video.length; i++) if (!free(i)) topBusy = i;
  const candidate = topBusy + 1;
  if (candidate < state.tracks.video.length) return candidate;
  if (state.tracks.video.length < MAX_TRACKS) {
    state.tracks.video.push({ hidden: false });
    return state.tracks.video.length - 1;
  }
  return state.tracks.video.length - 1;
}

export function addTextClip(start = state.playhead) {
  const dur = 5;
  const s = q(Math.max(0, start));
  commit();
  const track = pickVideoTrackForOverlay(s, dur);
  const c = {
    id: uid(), mediaId: null, type: 'video', kind: 'text', track, start: s, in: 0, out: dur, linkId: null,
    x: 0, y: 0, rotation: 0, opacity: 1, fadeIn: 0, fadeOut: 0,
    text: 'Your text here',
    font: TEXT_FONTS[0][0],
    size: Math.max(36, Math.round(state.project.height * 0.068)),
    weight: '700',
    italic: false,
    align: 'center',
    color: '#ffffff',
    strokeColor: '#000000',
    strokeWidth: 4,
    bgEnabled: false,
    bgColor: '#0a0a0c',
    bgOpacity: 0.78,
    bgRadius: 12,
    bgPadX: 28,
    bgPadY: 14,
    shadow: false,
  };
  state.clips.push(c);
  carveFor([c]);
  state.selection = new Set([c.id]);
  return c;
}

export function addShapeClip(shapeId = 'rect', start = state.playhead) {
  const preset = shapePresetById(shapeId);
  const dur = 5;
  const s = q(Math.max(0, start));
  const scaleRef = state.project.height / 1080;
  commit();
  const track = pickVideoTrackForOverlay(s, dur);
  const c = {
    id: uid(), mediaId: null, type: 'video', kind: 'shape', track, start: s, in: 0, out: dur, linkId: null,
    x: 0, y: 0,
    w: Math.max(20, Math.round(preset.w * scaleRef)),
    h: Math.max(8, Math.round(preset.h * scaleRef)),
    rotation: 0, opacity: 1, fadeIn: 0, fadeOut: 0,
    shape: preset.id,
    fill: preset.fill,
    fillEnabled: preset.fillEnabled,
    strokeColor: '#f4f5f7',
    strokeWidth: preset.strokeWidth,
    radius: Math.round((preset.radius || 0) * scaleRef),
  };
  state.clips.push(c);
  carveFor([c]);
  state.selection = new Set([c.id]);
  return c;
}

/** Remove everything on [s, e) of a track (overwrite edit), except clips in `exclude`. */
export function carve(type, track, s, e, exclude = new Set()) {
  for (const c of [...state.clips]) {
    if (c.type !== type || c.track !== track || exclude.has(c.id)) continue;
    const cs = c.start, ce = clipEnd(c);
    if (ce <= s + EPS || cs >= e - EPS) continue;
    if (cs >= s - EPS && ce <= e + EPS) {
      state.clips.splice(state.clips.indexOf(c), 1);
      state.selection.delete(c.id);
    } else if (cs < s && ce > e) {
      const right = structuredClone(c);
      right.id = uid(); right.start = e; right.linkId = null;
      if (isStill(c)) {
        right.in = 0; right.out = ce - e;
        c.in = 0; c.out = s - cs;
      } else {
        right.in = c.in + (e - cs);
        c.out = c.in + (s - cs);
      }
      if (right.fadeIn !== undefined) right.fadeIn = 0;
      if (c.fadeOut !== undefined) c.fadeOut = 0;
      state.clips.push(right);
    } else if (cs < s) {
      c.out = isStill(c) ? (s - cs) : (c.in + (s - cs));
    } else {
      const d = e - cs;
      c.start = e;
      if (isStill(c)) c.out = Math.max(frame(), ce - e);
      else c.in += d;
    }
  }
}

export function carveFor(clips) {
  const ids = new Set(clips.map(c => c.id));
  for (const c of clips) carve(c.type, c.track, c.start, clipEnd(c), ids);
}

/** First audio track (preferring `prefer`) that's free over [start, start+dur), so a video's sound doesn't overwrite anything. */
export function pickAudioTrack(prefer, start, dur) {
  const end = start + dur;
  const free = i => !state.clips.some(c => c.type === 'audio' && c.track === i && c.start < end - EPS && clipEnd(c) > start + EPS);
  const order = [prefer, ...state.tracks.audio.map((_, i) => i).filter(i => i !== prefer)];
  const f = order.find(free);
  return f !== undefined ? f : prefer;
}

/** Add a media item; video goes to a video track, its sound to the matching audio track. */
export function addMediaClips(media, preferType, track, start) {
  const created = [];
  if (!state.clips.length && media.hasVideo && !state.project.userSet) {
    state.project.width = Math.max(2, Math.round(media.width / 2) * 2);
    state.project.height = Math.max(2, Math.round(media.height / 2) * 2);
    state.project.fps = Math.round(media.fps * 1000) / 1000;
    emit('project');
  }
  start = q(Math.max(0, start));
  let vTrack = preferType === 'video' ? track : 0;
  let aTrack = preferType === 'audio' ? track : Math.min(track, state.tracks.audio.length - 1);
  if (preferType === 'video' && media.hasAudio) aTrack = pickAudioTrack(aTrack, start, media.duration);
  if (media.hasVideo && preferType === 'video') created.push(newClip(media, 'video', vTrack, start));
  else if (media.hasVideo && preferType === 'audio' && !media.hasAudio) created.push(newClip(media, 'video', 0, start));
  if (media.hasAudio) created.push(newClip(media, 'audio', aTrack, start));
  if (created.length === 2) { const l = uid(); created.forEach(c => (c.linkId = l)); }
  state.clips.push(...created);
  carveFor(created);
  return created;
}

/** Split clip (and its linked partners unless `solo`) at time t. Returns right-hand pieces. */
export function splitClipGroup(c, t, solo = false) {
  t = q(t);
  const group = solo ? [c] : linkedOf(c);
  const rights = [];
  const newLink = uid();
  for (const g of group) {
    if (t <= g.start + EPS || t >= clipEnd(g) - EPS) continue;
    const right = structuredClone(g);
    right.id = uid();
    right.start = t;
    if (isStill(g)) {
      const leftDur = t - g.start;
      const rightDur = clipEnd(g) - t;
      g.in = 0; g.out = leftDur;
      right.in = 0; right.out = rightDur;
    } else {
      right.in = g.in + (t - g.start);
      g.out = right.in;
    }
    if (g.fadeOut !== undefined) { right.fadeIn = 0; g.fadeOut = 0; }
    rights.push(right);
  }
  if (rights.length > 1) rights.forEach(r => (r.linkId = newLink));
  else if (rights.length === 1) rights[0].linkId = null;
  state.clips.push(...rights);
  return rights;
}

/** Split selected clips under the playhead, or every clip under it when none selected. */
export function splitAtPlayhead() {
  const t = q(state.playhead);
  let targets = state.clips.filter(c => t > c.start + EPS && t < clipEnd(c) - EPS);
  const sel = targets.filter(c => state.selection.has(c.id));
  if (sel.length) targets = sel;
  if (!targets.length) return false;
  commit();
  const rightsByLink = new Map();
  for (const c of targets) {
    const [r] = splitClipGroup(c, t, true);
    if (r && c.linkId) {
      if (!rightsByLink.has(c.linkId)) rightsByLink.set(c.linkId, []);
      rightsByLink.get(c.linkId).push(r);
    }
  }
  for (const rs of rightsByLink.values()) if (rs.length > 1) { const l = uid(); rs.forEach(r => (r.linkId = l)); }
  return true;
}

export function deleteClips(ids) {
  if (!ids.size) return false;
  commit();
  state.clips = state.clips.filter(c => !ids.has(c.id));
  for (const id of ids) state.selection.delete(id);
  return true;
}

/** Remove leading and interior empty gaps across the timeline while keeping overlapping clips aligned. */
export function closeGaps() {
  if (!state.clips.length) return false;
  const intervals = state.clips
    .map(c => [c.start, clipEnd(c)])
    .sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [s, e] of intervals) {
    if (!merged.length || s > merged[merged.length - 1][1] + EPS) merged.push([s, e]);
    else merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], e);
  }
  const shifts = [];
  let gap = 0, prevEnd = 0;
  for (const [s, e] of merged) {
    if (s > prevEnd + EPS) gap += s - prevEnd;
    shifts.push({ start: s, end: e, gap });
    prevEnd = e;
  }
  if (gap <= EPS) return false;
  commit();
  for (const c of state.clips) {
    const seg = shifts.find(x => c.start >= x.start - EPS && c.start <= x.end + EPS);
    if (seg && seg.gap > EPS) c.start = q(Math.max(0, c.start - seg.gap));
  }
  return true;
}

export function addTrack(type) {
  if (state.tracks[type].length >= MAX_TRACKS) return false;
  commit();
  state.tracks[type].push(type === 'video' ? { hidden: false } : { muted: false });
  return true;
}

export function removeTrack(type, idx) {
  if (state.tracks[type].length <= 1 || clipsOn(type, idx).length) return false;
  commit();
  state.tracks[type].splice(idx, 1);
  for (const c of state.clips) if (c.type === type && c.track > idx) c.track--;
  return true;
}

export function unlink(c) {
  if (!c.linkId) return;
  commit();
  for (const l of linkedOf(c)) l.linkId = null;
}

export function relinkSelection() {
  const v = selectedClips('video'), a = selectedClips('audio');
  if (v.length !== 1 || a.length !== 1) return false;
  commit();
  for (const x of [...linkedOf(v[0]), ...linkedOf(a[0])]) x.linkId = null;
  const l = uid();
  v[0].linkId = l; a[0].linkId = l;
  return true;
}

export function newProject() {
  state.project = { width: 1920, height: 1080, fps: 30, userSet: false };
  state.media = [];
  state.tracks = { video: [{ hidden: false }], audio: [{ muted: false }] };
  state.clips = [];
  state.playhead = 0;
  state.selection.clear();
  state.cropMode = false;
  state.filePath = null;
  resetHistory();
  markClean();
  emit('all');
}

export const clampScale = v => clamp(v, 0.05, 8);

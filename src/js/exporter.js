import { state, emit, mediaById, clipEnd, closeGaps, isGraphic, EPS, activeXfade, prevAdjacent } from './store.js';
import { renderGraphicPng } from './graphics.js';
import { el, fmtTC, toast } from './util.js';
import { cleanErr } from './media.js';

export const FORMATS = [
  { id: 'mp4', label: 'MP4 (H.264)', ext: 'mp4', name: 'MP4 video' },
  { id: 'mov', label: 'MOV (H.264)', ext: 'mov', name: 'QuickTime movie' },
  { id: 'mkv', label: 'MKV (H.264)', ext: 'mkv', name: 'Matroska video' },
  { id: 'webm', label: 'WebM (VP9)', ext: 'webm', name: 'WebM video' },
  { id: 'mp3', label: 'MP3 (Audio)', ext: 'mp3', name: 'MP3 audio', audio: true },
  { id: 'wav', label: 'WAV (Audio)', ext: 'wav', name: 'WAV audio', audio: true },
];
const COPY_EXTS = new Set(['mp4', 'mov', 'm4v', 'mkv', 'webm', 'ts', 'mts', 'avi', 'flv', 'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus']);
const AUDIO_COPY_EXTS = new Set(['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus']);
const REENCODE_VIDEO_EXTS = new Set(['mp4', 'mov', 'mkv', 'webm']);
const REENCODE_AUDIO_EXTS = new Set(['mp3', 'wav', 'm4a', 'flac', 'ogg', 'opus']);

function audioExtFor(rawExt, acodec) {
  if (AUDIO_COPY_EXTS.has(rawExt)) return rawExt;
  const c = String(acodec || '').toLowerCase();
  if (c === 'aac') return 'm4a';
  if (c === 'mp3') return 'mp3';
  if (c === 'opus') return 'opus';
  if (c === 'vorbis') return 'ogg';
  if (c === 'flac') return 'flac';
  if (c.startsWith('pcm_')) return 'wav';
  return null;
}

function activeDuration(videoClips, audioClips) {
  let end = 0;
  for (const c of videoClips) end = Math.max(end, clipEnd(c));
  for (const c of audioClips) end = Math.max(end, clipEnd(c));
  return end;
}

function formatsFor(info) {
  if (!info.hasVideo) return FORMATS.filter(f => f.audio);
  if (!info.hasAudio) return FORMATS.filter(f => !f.audio);
  return FORMATS;
}

const ICON_CLOSE = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>';
const ICON_CHECK = '<svg viewBox="0 0 24 24"><path d="M5 13l4 4L19 7"/></svg>';

let last = { mode: 'same', frameExact: false, format: 'mp4', quality: 'standard' };

const even = v => Math.max(2, Math.round(v / 2) * 2);
const extOf = p => { const m = /\.([^.\\/]+)$/.exec(p || ''); return m ? m[1].toLowerCase() : ''; };
const fmtBitrate = bps => bps >= 1e6 ? `${(bps / 1e6).toFixed(1)} Mbps` : `${Math.round(bps / 1000)} kbps`;

function activeClips() {
  const tv = state.tracks.video, ta = state.tracks.audio;
  const videoClips = state.clips
    .filter(c => c.type === 'video' && !tv[c.track].hidden)
    .sort((a, b) => a.track - b.track || a.start - b.start);
  const audioClips = state.clips
    .filter(c => c.type === 'audio' && !ta[c.track].muted && c.volume > 0)
    .sort((a, b) => a.start - b.start);
  return { videoClips, audioClips };
}

export function analyzeSameAsInput() {
  const { videoClips, audioClips } = activeClips();
  const hasVideo = videoClips.length > 0;
  const hasAudio = audioClips.length > 0;
  if (!hasVideo && !hasAudio) return null;

  const firstMediaClip = videoClips.find(c => !isGraphic(c)) || audioClips[0];
  const ref = firstMediaClip ? mediaById(firstMediaClip.mediaId) : null;
  const hasGraphics = videoClips.some(isGraphic);

  const rawExt = (ref && (ref.ext || extOf(ref.path))) || (hasVideo ? 'mp4' : 'mp3');
  const audioCopyExt = !hasVideo ? audioExtFor(rawExt, ref && ref.acodec) : null;
  const srcExt = hasVideo ? rawExt : (audioCopyExt || 'mp3');
  const matchExt = hasVideo
    ? (REENCODE_VIDEO_EXTS.has(rawExt) && !(ref && ref.isImage) ? rawExt : 'mp4')
    : (REENCODE_AUDIO_EXTS.has(rawExt) ? rawExt : (audioCopyExt && REENCODE_AUDIO_EXTS.has(audioCopyExt) ? audioCopyExt : 'mp3'));

  const tol = 1 / state.project.fps + EPS;
  let canCopy = true;
  let reason = '';
  let hasGaps = false;

  const fail = (msg, gap = false) => { canCopy = false; reason = msg; hasGaps = gap; };

  if (hasGraphics) {
    fail('Text or shape layers added');
  } else if (!ref || ref.isImage) {
    fail('Image clip requires encoding');
  } else if (!hasVideo && !audioCopyExt) {
    fail('Audio codec requires conversion');
  } else if (hasVideo && !COPY_EXTS.has(srcExt)) {
    fail(`.${srcExt.toUpperCase()} requires re-encoding`);
  } else if ([...videoClips, ...audioClips].some(c => mediaById(c.mediaId)?.path !== ref.path)) {
    fail('Multiple source files on timeline');
  } else if (hasVideo) {
    const vSorted = [...videoClips].sort((a, b) => a.start - b.start);
    const layered = vSorted.some((c, i) => i > 0 && c.start < clipEnd(vSorted[i - 1]) - EPS);
    const transformed = vSorted.some(c =>
      Math.abs(c.crop.l) > EPS || Math.abs(c.crop.t) > EPS || Math.abs(c.crop.r) > EPS || Math.abs(c.crop.b) > EPS ||
      Math.abs(c.scale - 1) > EPS || c.x !== 0 || c.y !== 0 || (Array.isArray(c.motion) && c.motion.length > 0));
    const faded = vSorted.some(c =>
      (c.fadeIn || 0) > EPS || (c.fadeOut || 0) > EPS || (c.opacity !== undefined && Math.abs(c.opacity - 1) > EPS) ||
      activeXfade(c) > 0);
    const resOrFpsChanged = even(state.project.width) !== even(ref.width) ||
      even(state.project.height) !== even(ref.height) || Math.abs(state.project.fps - ref.fps) > 0.05;

    if (layered) fail('Layered video tracks');
    else if (transformed) fail('Visual crop or transform applied');
    else if (faded) fail('Video fade, crossfade or opacity applied');
    else if (resOrFpsChanged) fail('Resolution or frame rate changed');
    else if (hasAudio) {
      const audioMismatch = audioClips.length !== vSorted.length || audioClips.some((a, i) => {
        const v = vSorted[i];
        return Math.abs(a.start - v.start) > tol || Math.abs(a.in - v.in) > tol || Math.abs(a.out - v.out) > tol ||
          Math.abs(a.volume - 1) > EPS || a.fadeIn > EPS || a.fadeOut > EPS;
      });
      if (audioMismatch) fail('Audio volume, fade, or offset changed');
    }
    if (canCopy) {
      const gap = vSorted[0].start > tol || vSorted.some((c, i) => i > 0 && Math.abs(c.start - clipEnd(vSorted[i - 1])) > tol);
      if (gap) fail('Timeline has empty gaps', true);
    }
  } else {
    const aOverlap = audioClips.some((c, i) => i > 0 && c.start < clipEnd(audioClips[i - 1]) - EPS);
    const aEdited = audioClips.some(a => Math.abs(a.volume - 1) > EPS || a.fadeIn > EPS || a.fadeOut > EPS);
    const gap = audioClips[0].start > tol || audioClips.some((c, i) => i > 0 && Math.abs(c.start - clipEnd(audioClips[i - 1])) > tol);
    if (aOverlap || aEdited) fail('Audio volume, fade, or mixing applied');
    else if (gap) fail('Timeline has empty gaps', true);
  }

  const primary = hasVideo ? [...videoClips].sort((a, b) => a.start - b.start) : audioClips;
  const segments = primary.map(c => ({ in: c.in, dur: c.out - c.in }));
  const isCut = !!ref && (segments.length > 1 || segments[0].in > 0.05 || segments[0].dur < ref.duration - 0.05);
  const copy = canCopy && ref ? { path: ref.path, segments, hasVideo, hasAudio, ext: srcExt } : null;
  const duration = activeDuration(videoClips, audioClips);
  const audioDuration = activeDuration([], audioClips);

  return { ref, srcExt, matchExt, hasVideo, hasAudio, canCopy, reason, hasGaps, isCut, copy, duration, audioDuration };
}

export function buildPlan(format, quality, opts = {}) {
  if (opts.mode === 'copy' && opts.copy) {
    return {
      mode: 'copy',
      copy: opts.copy,
      project: { width: state.project.width, height: state.project.height, fps: state.project.fps },
      duration: opts.copy.segments.reduce((s, x) => s + x.dur, 0),
      format: opts.copy.ext,
    };
  }
  const { videoClips, audioClips } = activeClips();
  const isAudioOut = REENCODE_AUDIO_EXTS.has(format) || !videoClips.length;
  const outVideo = isAudioOut ? [] : videoClips;
  const P = state.project;
  const mappedVideo = outVideo.map(c => {
    if (isGraphic(c)) {
      return {
        kind: c.kind,
        dur: c.out - c.in,
        start: c.start,
        opacity: c.opacity !== undefined ? c.opacity : 1,
        fadeIn: c.fadeIn || 0,
        fadeOut: c.fadeOut || 0,
        pngData: renderGraphicPng(c, P.width, P.height),
      };
    }
    const m = mediaById(c.mediaId);
    // Crossfade out of this clip: it keeps playing (or holds its last frame) under the next clip's fade-in.
    const next = outVideo.find(n => n !== c && prevAdjacent(n) === c && activeXfade(n) > 0);
    const tail = next ? activeXfade(next) : 0;
    const avail = m.isImage ? tail : Math.max(0, (m.duration || 0) - c.out);
    const run = Math.min(tail, avail);
    return {
      kind: 'media',
      isImage: !!m.isImage,
      path: m.path,
      in: c.in,
      dur: c.out - c.in + run,
      fadeBase: c.out - c.in,
      hold: Math.max(0, tail - run),
      xfadeIn: activeXfade(c),
      start: c.start,
      crop: c.crop,
      motion: Array.isArray(c.motion) && c.motion.length ? c.motion : null,
      scale: c.scale,
      x: c.x,
      y: c.y,
      opacity: c.opacity !== undefined ? c.opacity : 1,
      fadeIn: c.fadeIn || 0,
      fadeOut: c.fadeOut || 0,
      width: m.width,
      height: m.height,
    };
  });
  const mappedAudio = audioClips.map(c => {
    const m = mediaById(c.mediaId);
    return { path: m.path, in: c.in, dur: c.out - c.in, start: c.start, volume: c.volume, fadeIn: c.fadeIn, fadeOut: c.fadeOut };
  });
  return {
    mode: opts.mode || 'custom',
    project: { width: P.width, height: P.height, fps: P.fps },
    duration: activeDuration(outVideo, audioClips),
    format,
    quality,
    source: opts.source || null,
    videoClips: mappedVideo,
    audioClips: mappedAudio,
  };
}

function specRow(k, ...v) {
  return el('div', { class: 'export-row' }, el('span', { class: 'k' }, k), el('span', { class: 'v' }, ...v));
}

export function openExportDialog() {
  if (!state.clips.length) { toast('Add some clips to the timeline first.'); return; }
  const missing = state.clips.filter(c => !isGraphic(c)).map(c => mediaById(c.mediaId)).filter(m => !m || m.missing);
  if (missing.length) { toast('Some media files are missing — relink or remove those clips first.', 'error'); return; }
  if (!analyzeSameAsInput()) { toast('All tracks are hidden or muted — nothing to export.'); return; }

  const root = document.getElementById('modal-root');
  const close = () => { root.innerHTML = ''; document.removeEventListener('keydown', onKey, true); };
  const onKey = e => { if (e.key === 'Escape' && !busy) { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  let busy = false;

  const closeIconBtn = el('button', { class: 'icon ghost modal-close', title: 'Close (Esc)', html: ICON_CLOSE, onclick: () => { if (!busy) close(); } });
  const body = el('div', { class: 'modal-body' });
  const startBtn = el('button', { class: 'primary' }, 'Export…');
  const cancelBtn = el('button', { class: 'ghost', onclick: () => close() }, 'Cancel');
  const footer = el('div', { class: 'modal-foot' }, cancelBtn, startBtn);
  const modal = el('div', { class: 'modal' },
    el('div', { class: 'modal-head' }, el('span', {}, 'Export'), closeIconBtn),
    body,
    footer);
  root.append(el('div', { class: 'modal-backdrop', onclick: e => { if (e.target === e.currentTarget && !busy) close(); } }, modal));

  let mode = last.mode;
  let frameExact = last.frameExact;
  let customFmt = last.format;
  let customQual = last.quality;

  function renderForm() {
    const info = analyzeSameAsInput();
    if (!info) { close(); return; }
    const P = state.project;
    body.innerHTML = '';

    const tabs = el('div', { class: 'export-seg' },
      el('button', { class: mode === 'same' ? 'active' : '', onclick: () => { mode = 'same'; renderForm(); } }, 'Same as input'),
      el('button', { class: mode === 'custom' ? 'active' : '', onclick: () => { mode = 'custom'; renderForm(); } }, 'Custom'));
    body.append(tabs);

    if (mode === 'same') {
      const useCopy = info.canCopy && !frameExact;
      const outExt = useCopy ? info.srcExt : info.matchExt;
      const ref = info.ref;

      const methodLabel = useCopy ? 'Stream copy (lossless)' : 'Re-encode (match source)';
      const rows = [
        specRow('Method', el('span', { class: 'export-dot ' + (useCopy ? 'copy' : 'match') }), methodLabel),
        specRow('Format', outExt.toUpperCase()),
      ];
      if (info.hasVideo) {
        rows.push(specRow('Video', `${P.width} × ${P.height} · ${P.fps} fps`));
        if (ref && ref.vbitrate > 0) rows.push(specRow('Bitrate', fmtBitrate(ref.vbitrate)));
      } else {
        rows.push(specRow('Video', 'None (audio only)'));
      }
      if (info.hasAudio) {
        const aParts = [];
        if (ref && ref.abitrate > 0) aParts.push(fmtBitrate(ref.abitrate));
        if (ref && ref.sampleRate) aParts.push(`${(ref.sampleRate / 1000).toFixed(ref.sampleRate % 1000 ? 1 : 0)} kHz`);
        rows.push(specRow('Audio', aParts.length ? aParts.join(' · ') : 'Original'));
      } else if (info.hasVideo) {
        rows.push(specRow('Audio', 'None (video only)'));
      }
      rows.push(specRow('Duration', el('span', { class: 'mono' }, fmtTC(info.duration, P.fps))));
      body.append(el('div', { class: 'export-specs' }, ...rows));

      if (!info.canCopy && info.reason) {
        const note = el('div', { class: 'export-note' }, el('span', {}, info.reason));
        if (info.hasGaps) {
          note.append(el('button', {
            class: 'link-btn',
            title: 'Slide clips together to remove empty gaps for lossless stream copy',
            onclick: () => { if (closeGaps()) { emit('clips'); renderForm(); } },
          }, 'Close gaps'));
        }
        body.append(note);
      }

      if (info.canCopy && info.isCut) {
        const chk = el('input', { type: 'checkbox', checked: frameExact });
        chk.addEventListener('change', () => { frameExact = chk.checked; renderForm(); });
        body.append(el('label', { class: 'export-opt' },
          el('span', { class: 'export-opt-text' },
            el('span', { class: 'export-opt-title' }, 'Frame-exact cuts'),
            el('span', { class: 'muted small' }, 'Re-encode at source bitrate instead of keyframe copy')),
          chk,
          el('span', { class: 'switch' })));
      }
    } else {
      const availFormats = formatsFor(info);
      if (!availFormats.some(f => f.id === customFmt)) customFmt = availFormats[0].id;
      const fmt = el('select', {}, availFormats.map(f => el('option', { value: f.id }, f.label)));
      fmt.value = customFmt;
      fmt.addEventListener('change', () => { customFmt = fmt.value; renderForm(); });
      const qual = el('select', {},
        el('option', { value: 'high' }, 'High'),
        el('option', { value: 'standard' }, 'Standard'),
        el('option', { value: 'small' }, 'Small'));
      qual.value = customQual;
      qual.addEventListener('change', () => { customQual = qual.value; });

      const isAudio = !!availFormats.find(f => f.id === customFmt)?.audio;
      const grid = el('div', { class: 'export-custom-grid' + (customFmt === 'wav' ? ' single' : '') },
        el('div', { class: 'field' }, el('label', {}, 'Format'), fmt));
      if (customFmt !== 'wav') grid.append(el('div', { class: 'field' }, el('label', {}, 'Quality'), qual));
      body.append(grid);

      const rows = [];
      if (isAudio) {
        if (!info.hasVideo) rows.push(specRow('Video', 'None (audio only)'));
      } else {
        rows.push(specRow('Video', `${P.width} × ${P.height} · ${P.fps} fps`));
        if (!info.hasAudio) rows.push(specRow('Audio', 'None (video only)'));
      }
      rows.push(specRow('Duration', el('span', { class: 'mono' }, fmtTC(isAudio ? info.audioDuration : info.duration, P.fps))));
      body.append(el('div', { class: 'export-specs' }, ...rows));
    }
  }

  renderForm();

  startBtn.addEventListener('click', async () => {
    const info = analyzeSameAsInput();
    if (!info) return;
    last = { mode, frameExact, format: customFmt, quality: customQual };

    let ext, label, plan;
    if (mode === 'same') {
      const useCopy = info.canCopy && !frameExact;
      ext = useCopy ? info.srcExt : info.matchExt;
      label = `${ext.toUpperCase()} file`;
      if (useCopy) {
        plan = buildPlan(ext, 'source', { mode: 'copy', copy: info.copy });
      } else {
        const ref = info.ref || {};
        plan = buildPlan(ext, 'source', {
          mode: 'match',
          source: { vbitrate: ref.vbitrate || 0, abitrate: ref.abitrate || 0, sampleRate: ref.sampleRate || 48000, channels: ref.channels || 2 },
        });
      }
    } else {
      const availFormats = formatsFor(info);
      const f = availFormats.find(x => x.id === customFmt) || availFormats[0];
      customFmt = f.id;
      last.format = customFmt;
      ext = f.ext;
      label = f.name;
      plan = buildPlan(f.id, customQual);
    }

    const base = state.filePath
      ? state.filePath.split(/[\\/]/).pop().replace(/\.montage$/i, '')
      : (info.ref ? info.ref.name.replace(/\.[^.]+$/, '') + '_cut' : 'Montage_export');
    const out = await window.api.chooseExportPath(`${base}.${ext}`, ext, label);
    if (!out) return;
    busy = true;
    closeIconBtn.disabled = true;
    const bar = el('div', { class: 'progress-fill' });
    const pct = el('span', { class: 'mono' }, '0%');
    body.innerHTML = '';
    body.append(
      el('div', {}, plan.mode === 'copy' ? 'Copying ' : 'Rendering ', el('strong', {}, out.split(/[\\/]/).pop())),
      el('div', { class: 'progress' }, bar),
      el('div', { class: 'progress-label' }, el('span', {}, 'Keep Montage open'), pct));
    footer.innerHTML = '';
    const stop = el('button', { onclick: () => window.api.exportCancel() }, 'Cancel export');
    footer.append(stop);
    const off = window.api.onExportProgress(p => { bar.style.width = (p * 100).toFixed(1) + '%'; pct.textContent = Math.floor(p * 100) + '%'; });
    const t0 = performance.now();
    let res;
    try { res = await window.api.exportStart(plan, out); }
    catch (err) { res = { ok: false, error: cleanErr(err) }; }
    off();
    busy = false;
    closeIconBtn.disabled = false;
    body.innerHTML = '';
    footer.innerHTML = '';
    if (res.ok) {
      body.append(el('div', { class: 'export-done' },
        el('div', { class: 'done-icon', html: ICON_CHECK }),
        el('div', {}, 'Export finished in ', ((performance.now() - t0) / 1000).toFixed(1), 's'),
        el('div', { class: 'muted small path' }, out)));
      footer.append(el('button', { onclick: () => window.api.showItem(out) }, 'Show in folder'), el('button', { class: 'primary', onclick: close }, 'Done'));
    } else if (res.canceled) {
      close();
      toast('Export canceled.');
    } else {
      body.append(el('div', {}, 'Export failed'), el('pre', { class: 'err' }, res.error || 'Unknown error'));
      footer.append(el('button', { class: 'primary', onclick: close }, 'Close'));
    }
  });
}

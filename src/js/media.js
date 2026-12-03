import { state, emit, commit, addMediaClips, mediaById, q, totalDuration } from './store.js';
import { uid, el, fmtDur, toast, setStatus } from './util.js';

/** Probe files and add them to the bin. Returns the new media items. Failures are pushed to `errors` if given. */
export async function importPaths(paths, errors = null) {
  const added = [];
  for (const p of paths) {
    const existing = state.media.find(m => m.path === p);
    if (existing) { added.push(existing); continue; }
    setStatus(`Reading ${p.split(/[\\/]/).pop()}…`);
    try {
      const info = await window.api.probe(p);
      const m = { id: uid(), ...info, thumbs: [], peaks: null };
      state.media.push(m);
      added.push(m);
      loadExtras(m);
    } catch (err) {
      toast(`${p.split(/[\\/]/).pop()}: ${cleanErr(err)}`, 'error', 5000);
      if (errors) errors.push({ path: p, error: cleanErr(err) });
    }
  }
  setStatus('');
  if (added.length) emit('media');
  return added;
}

/** Thumbnails & waveform, in the background. */
export async function loadExtras(m) {
  if (m.isImage) {
    m.thumbs = [{ t: 0, src: m.url }];
    emit('media');
    return;
  }
  if (m.hasVideo) {
    const count = Math.max(3, Math.min(16, Math.ceil(m.duration / 4)));
    window.api.thumbs(m.path, m.duration, count).then(t => { m.thumbs = t; emit('media'); }).catch(() => {});
  }
  if (m.hasAudio) {
    window.api.peaks(m.path).then(p => { m.peaks = p; emit('media'); }).catch(() => {});
  }
}

export async function importDialog() {
  const paths = await window.api.openMedia();
  return paths.length ? importPaths(paths) : [];
}

export function addToTimelineEnd(m) {
  commit();
  const created = addMediaClips(m, m.hasVideo ? 'video' : 'audio', 0, q(totalDuration()));
  state.selection = new Set(created.map(c => c.id));
  emit('clips');
}

export function renderBin(root) {
  root.innerHTML = '';
  if (!state.media.length) {
    root.append(el('div', { class: 'bin-empty', title: 'Double-click to import files' },
      el('div', { class: 'bin-empty-icon', html: '<svg viewBox="0 0 24 24"><path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/></svg>' }),
      el('div', {}, 'Drop video, image or audio here'),
      el('div', { class: 'muted small' }, 'Double-click or click + Import')));
    return;
  }
  for (const m of state.media) {
    const used = state.clips.some(c => c.mediaId === m.id);
    const thumb = m.thumbs && m.thumbs.length ? m.thumbs[Math.floor(m.thumbs.length / 2)].src : null;
    const item = el('div', {
      class: 'bin-item' + (m.missing ? ' missing' : ''),
      draggable: 'true',
      title: m.path + (m.missing ? '\n(file not found)' : '') + '\nDouble-click to add at the end of the timeline',
      ondragstart: e => {
        e.dataTransfer.setData('application/x-montage-media', m.id);
        e.dataTransfer.effectAllowed = 'copy';
        window.__dragMediaId = m.id;
      },
      ondragend: () => { window.__dragMediaId = null; },
      ondblclick: () => addToTimelineEnd(m),
    },
    el('div', { class: 'bin-thumb ' + (m.hasVideo ? 'video' : 'audio') },
      thumb ? el('img', { src: thumb, draggable: 'false' }) : el('span', { html: m.hasVideo ? VIDEO_ICON : AUDIO_ICON }),
      el('span', { class: 'bin-dur' }, fmtDur(m.duration))),
    el('div', { class: 'bin-meta' },
      el('div', { class: 'bin-name' }, m.name),
      el('div', { class: 'muted small' },
        m.isImage ? `${m.width}×${m.height} · image` : (m.hasVideo ? `${m.width}×${m.height} · ${Math.round(m.fps * 100) / 100} fps${m.hasAudio ? ' · sound' : ''}` : 'Audio'))),
    el('div', { class: 'bin-actions' },
      el('button', { class: 'icon-btn', title: 'Add to end of timeline', html: PLUS_ICON, onclick: e => { e.stopPropagation(); addToTimelineEnd(m); } }),
      el('button', {
        class: 'icon-btn', title: used ? 'In use on the timeline' : 'Remove from project', disabled: used, html: TRASH_ICON,
        onclick: e => {
          e.stopPropagation();
          state.media = state.media.filter(x => x !== m);
          emit('media');
        },
      })));
    root.append(item);
  }
}

export function cleanErr(err) {
  const msg = String(err && err.message || err);
  return msg.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

export { mediaById };

const VIDEO_ICON = '<svg viewBox="0 0 24 24"><rect x="2" y="5" width="15" height="14" rx="2"/><path d="M17 10l5-3v10l-5-3z"/></svg>';
const AUDIO_ICON = '<svg viewBox="0 0 24 24"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>';
const PLUS_ICON = '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>';
const TRASH_ICON = '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';

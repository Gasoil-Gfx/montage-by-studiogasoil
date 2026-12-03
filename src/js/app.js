import {
  state, subscribe, emit, commit, undo, redo, canUndo, canRedo, q, frame, totalDuration, editPoints, clipById,
  splitAtPlayhead, deleteClips, expandLinks, addTrack, addTextClip, addShapeClip, isGraphic, hasMotion,
  newProject, markClean, resetHistory, MAX_TRACKS,
} from './store.js';
import { SHAPE_PRESETS } from './graphics.js';
import { Player } from './player.js';
import { Timeline } from './timeline.js';
import { Inspector } from './inspector.js';
import { importPaths, importDialog, renderBin, loadExtras, cleanErr } from './media.js';
import { openExportDialog } from './exporter.js';
import { installAutomation } from './automation.js';
import { el, fmtTC, toast, clamp } from './util.js';

const $ = id => document.getElementById(id);

const player = new Player($('frame'), $('preview'), $('overlay'), $('media-pool'));
const timeline = new Timeline({
  wrap: $('tl-wrap'), canvas: $('tl-canvas'), headers: $('tl-headers'),
  hscroll: $('tl-hscroll'), hinner: $('tl-hscroll-inner'),
  onImportFiles: files => importPaths(files.map(f => window.api.pathForFile(f)).filter(Boolean)),
});
const inspector = new Inspector($('inspector'));

// ---------- reactive UI ----------
let lastTrackCount = '';
subscribe(what => {
  const trackKey = `${state.tracks.video.length}/${state.tracks.audio.length}`;
  if (what === 'tracks' || what === 'all' || what === 'clips' || trackKey !== lastTrackCount) {
    lastTrackCount = trackKey;
    timeline.layout();
  }
  timeline.invalidate();
  if (what === 'project' || what === 'all') { player.layout(); }
  if (what === 'playhead') {
    if (player.playing) timeline.follow();
  } else if (what === 'seek') {
    timeline.follow();
    player.refresh();
  } else if (what !== 'playstate' && what !== 'zoom' && what !== 'dirty') {
    player.refresh();
  }
  if (['selection', 'clips', 'all', 'project', 'clipprops', 'cropmode', 'tracks'].includes(what)) {
    if (what === 'selection' || what === 'all') {
      const v = [...state.selection].map(clipById).filter(c => c && c.type === 'video' && !isGraphic(c));
      if (state.cropMode && v.length !== 1) { state.cropMode = false; }
    }
    inspector.update(what === 'selection' || what === 'all' || what === 'project');
  } else if ((what === 'seek' || (what === 'playhead' && !player.playing)) &&
    [...state.selection].some(id => hasMotion(clipById(id)))) {
    inspector.update(); // animated values change with the playhead
  }
  if (['media', 'clips', 'all'].includes(what)) renderBin($('bin-list'));
  updateChrome();
});

function updateChrome() {
  const fps = state.project.fps;
  $('tc').textContent = fmtTC(state.playhead, fps);
  $('tc-dur').textContent = fmtTC(totalDuration(), fps);
  $('btn-play').innerHTML = player.playing ? ICON_PAUSE : ICON_PLAY;
  $('btn-play').title = player.playing ? 'Pause (Space)' : 'Play (Space)';
  $('btn-undo').disabled = !canUndo();
  $('btn-redo').disabled = !canRedo();
  $('btn-add-video').disabled = state.tracks.video.length >= MAX_TRACKS;
  $('btn-add-audio').disabled = state.tracks.audio.length >= MAX_TRACKS;
  $('btn-add-video').title = state.tracks.video.length >= MAX_TRACKS ? `Maximum of ${MAX_TRACKS} video tracks` : 'Add a video track';
  $('btn-add-audio').title = state.tracks.audio.length >= MAX_TRACKS ? `Maximum of ${MAX_TRACKS} audio tracks` : 'Add an audio track';
  $('track-count').textContent = `V ${state.tracks.video.length}/${MAX_TRACKS} · A ${state.tracks.audio.length}/${MAX_TRACKS}`;
  $('btn-delete').disabled = state.selection.size === 0;
  $('snap').checked = state.snap;
  document.querySelectorAll('[data-tool]').forEach(b => b.classList.toggle('active', b.dataset.tool === state.tool));
  $('stage').classList.toggle('cropping', state.cropMode);
  const name = state.filePath ? state.filePath.split(/[\\/]/).pop().replace(/\.montage$/i, '') : 'Untitled';
  $('project-name').textContent = name + (state.dirty ? ' •' : '');
  const title = `${name}${state.dirty ? ' •' : ''} — Montage`;
  if (document.title !== title) { document.title = title; window.api.setTitle(title); }
  const z = $('zoom');
  if (document.activeElement !== z) z.value = zoomToSlider(timeline.zoom);
}

// zoom slider is logarithmic
const ZMIN = 0.5;
const zmax = () => state.project.fps * 30;
const zoomToSlider = z => Math.round(100 * Math.log(z / ZMIN) / Math.log(zmax() / ZMIN));
const sliderToZoom = v => ZMIN * Math.pow(zmax() / ZMIN, v / 100);

// ---------- actions ----------
function seek(t) {
  if (player.playing) player.pause();
  state.playhead = clamp(q(t), 0, Math.max(totalDuration(), 0));
  emit('seek');
}
const stepFrames = n => seek(state.playhead + n * frame());
function jumpEdit(dir) {
  const pts = editPoints();
  const t = state.playhead;
  const next = dir > 0 ? pts.find(p => p > t + 1e-6) : [...pts].reverse().find(p => p < t - 1e-6);
  if (next !== undefined) seek(next);
}
function doSplit() {
  if (splitAtPlayhead()) emit('clips');
  else toast('Put the playhead over a clip to split it.');
}
function doDelete(solo = false) {
  const ids = solo ? new Set(state.selection) : expandLinks(state.selection);
  if (deleteClips(ids)) emit('clips');
}
function setTool(t) { state.tool = t; emit('tool'); }
function toggleSnap() { state.snap = !state.snap; toast(state.snap ? 'Snap on' : 'Snap off', 'info', 1200); emit('snap'); }
async function doImport() { await importDialog(); }

function serialize() {
  return {
    app: 'montage', version: 1,
    project: state.project, tracks: state.tracks, clips: state.clips,
    media: state.media.map(m => ({
      id: m.id, path: m.path, name: m.name, ext: m.ext, duration: m.duration, isImage: !!m.isImage, hasVideo: m.hasVideo, hasAudio: m.hasAudio,
      width: m.width, height: m.height, fps: m.fps, vcodec: m.vcodec, acodec: m.acodec,
      vbitrate: m.vbitrate, abitrate: m.abitrate, sampleRate: m.sampleRate, channels: m.channels, url: m.url,
    })),
  };
}
async function save(saveAs = false) {
  try {
    const p = await window.api.saveProject(serialize(), saveAs ? null : state.filePath);
    if (!p) return false;
    state.filePath = p;
    markClean();
    toast('Project saved.', 'info', 1500);
    return true;
  } catch (err) { toast('Could not save: ' + cleanErr(err), 'error'); return false; }
}
function confirmDiscard() {
  return !state.dirty || confirm('You have unsaved changes. Discard them?');
}
async function open() {
  if (!confirmDiscard()) return;
  let r;
  try { r = await window.api.openProject(); } catch (err) { toast('Could not open: ' + cleanErr(err), 'error'); return; }
  if (!r) return;
  try { await loadProject(r); } catch (err) { toast(cleanErr(err), 'error'); }
}
/** Replace the current project with `r.data` (a parsed .montage file). Returns the number of missing media files. */
async function loadProject(r) {
  const d = r.data;
  if (!d || d.app !== 'montage') throw new Error('That is not a Montage project.');
  if (player.playing) player.pause();
  newProject();
  state.project = d.project;
  state.tracks = d.tracks;
  state.clips = d.clips;
  state.media = d.media.map(m => ({ ...m, thumbs: [], peaks: null }));
  state.filePath = r.filePath;
  player.purge();
  for (const m of state.media) {
    m.missing = !(await window.api.exists(m.path));
    if (!m.missing) {
      if (m.vbitrate === undefined) {
        window.api.probe(m.path).then(info => {
          Object.assign(m, { ext: info.ext, vbitrate: info.vbitrate, abitrate: info.abitrate, sampleRate: info.sampleRate, channels: info.channels });
        }).catch(() => {});
      }
      loadExtras(m);
    }
  }
  const missing = state.media.filter(m => m.missing).length;
  if (missing) toast(`${missing} media file(s) could not be found.`, 'error', 5000);
  resetHistory();
  markClean();
  emit('all');
  timeline.zoomToFit();
  return missing;
}
function doNew() {
  if (!confirmDiscard()) return;
  if (player.playing) player.pause();
  newProject();
  player.purge();
}

// ---------- wiring ----------
$('btn-new').onclick = doNew;
$('btn-open').onclick = open;
$('btn-save').onclick = () => save(false);
$('btn-undo').onclick = undo;
$('btn-redo').onclick = redo;
$('btn-export').onclick = openExportDialog;
$('btn-import').onclick = doImport;
$('bin-list').addEventListener('dblclick', e => {
  if (!e.target.closest('.bin-item') && !e.target.closest('button')) doImport();
});
$('btn-play').onclick = () => player.toggle();
$('btn-start').onclick = () => seek(0);
$('btn-end').onclick = () => seek(totalDuration());
$('btn-prev').onclick = () => stepFrames(-1);
$('btn-next').onclick = () => stepFrames(1);
function doAddText() {
  addTextClip(state.playhead);
  emit('tracks');
  emit('selection');
  emit('clips');
  const ta = document.getElementById('insp-text-input');
  if (ta) { ta.focus(); ta.select(); }
}
function doAddShape(shapeId) {
  addShapeClip(shapeId, state.playhead);
  $('shape-menu').hidden = true;
  emit('tracks');
  emit('selection');
  emit('clips');
}

$('btn-split').onclick = doSplit;
$('btn-delete').onclick = () => doDelete();
$('btn-add-text').onclick = doAddText;
{
  const menu = $('shape-menu');
  const btn = $('btn-add-shape');
  for (const p of SHAPE_PRESETS) {
    menu.append(el('button', { class: 'shape-menu-item', onclick: () => doAddShape(p.id) },
      el('span', { html: p.icon }), el('span', {}, p.label)));
  }
  btn.onclick = e => { e.stopPropagation(); menu.hidden = !menu.hidden; };
  document.addEventListener('click', e => { if (!menu.hidden && !menu.contains(e.target) && e.target !== btn) menu.hidden = true; });
}
$('btn-add-video').onclick = () => { if (addTrack('video')) emit('tracks'); };
$('btn-add-audio').onclick = () => { if (addTrack('audio')) emit('tracks'); };
$('snap').onchange = () => { state.snap = $('snap').checked; emit('snap'); };
document.querySelectorAll('[data-tool]').forEach(b => { b.onclick = () => setTool(b.dataset.tool); });
$('zoom').oninput = () => timeline.setZoom(sliderToZoom(+$('zoom').value));
$('zoom-in').onclick = () => timeline.setZoom(timeline.zoom * 1.5);
$('zoom-out').onclick = () => timeline.setZoom(timeline.zoom / 1.5);
$('zoom-fit').onclick = () => timeline.zoomToFit();

// Drop files anywhere (outside the timeline) to import them.
document.addEventListener('dragover', e => {
  if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); document.body.classList.add('drop-hover'); }
});
document.addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('drop-hover'); });
document.addEventListener('drop', async e => {
  e.preventDefault();
  document.body.classList.remove('drop-hover');
  const files = [...e.dataTransfer.files];
  if (files.length) await importPaths(files.map(f => window.api.pathForFile(f)).filter(Boolean));
});
$('tl-canvas').addEventListener('drop', () => document.body.classList.remove('drop-hover'));

// Resizable timeline
{
  const sp = $('splitter');
  let startY, startH;
  sp.addEventListener('pointerdown', e => {
    sp.setPointerCapture(e.pointerId);
    startY = e.clientY;
    startH = $('timeline').getBoundingClientRect().height;
    sp.classList.add('active');
  });
  sp.addEventListener('pointermove', e => {
    if (startY === undefined) return;
    const h = clamp(startH - (e.clientY - startY), 200, window.innerHeight - 300);
    document.documentElement.style.setProperty('--tl-h', h + 'px');
  });
  const end = () => { startY = undefined; sp.classList.remove('active'); };
  sp.addEventListener('pointerup', end);
  sp.addEventListener('pointercancel', end);
}

// ---------- keyboard ----------
document.addEventListener('keydown', e => {
  const tag = (e.target.tagName || '').toLowerCase();
  const typing = (tag === 'input' && !['range', 'checkbox'].includes(e.target.type)) || tag === 'select' || tag === 'textarea';
  if (document.querySelector('.modal-backdrop')) return;
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();

  if (mod) {
    if (k === 'z' && !e.shiftKey) { if (!typing) { e.preventDefault(); undo(); } return; }
    if ((k === 'z' && e.shiftKey) || k === 'y') { if (!typing) { e.preventDefault(); redo(); } return; }
    if (k === 's') { e.preventDefault(); save(e.shiftKey); return; }
    if (k === 'o') { e.preventDefault(); open(); return; }
    if (k === 'n') { e.preventDefault(); doNew(); return; }
    if (k === 'i') { e.preventDefault(); doImport(); return; }
    if (k === 'e') { e.preventDefault(); openExportDialog(); return; }
    if (k === 'a' && !typing) { e.preventDefault(); state.selection = new Set(state.clips.map(c => c.id)); emit('selection'); return; }
    if ((k === '=' || k === '+') && !typing) { e.preventDefault(); timeline.setZoom(timeline.zoom * 1.5); return; }
    if (k === '-' && !typing) { e.preventDefault(); timeline.setZoom(timeline.zoom / 1.5); return; }
    return;
  }
  if (typing) {
    if (e.key === 'Escape') e.target.blur();
    return;
  }
  switch (e.key) {
    case ' ': e.preventDefault(); player.toggle(); break;
    case 'ArrowLeft': e.preventDefault(); e.shiftKey ? seek(state.playhead - 1) : stepFrames(-1); break;
    case 'ArrowRight': e.preventDefault(); e.shiftKey ? seek(state.playhead + 1) : stepFrames(1); break;
    case 'ArrowUp': e.preventDefault(); jumpEdit(-1); break;
    case 'ArrowDown': e.preventDefault(); jumpEdit(1); break;
    case 'Home': e.preventDefault(); seek(0); break;
    case 'End': e.preventDefault(); seek(totalDuration()); break;
    case 'Delete': case 'Backspace': e.preventDefault(); doDelete(e.altKey); break;
    case 'Escape':
      if (!$('shape-menu').hidden) { $('shape-menu').hidden = true; }
      else if (state.cropMode) { state.cropMode = false; emit('cropmode'); }
      else { state.selection.clear(); emit('selection'); }
      break;
    case '+': case '=': timeline.setZoom(timeline.zoom * 1.5); break;
    case '-': timeline.setZoom(timeline.zoom / 1.5); break;
    case '\\': timeline.zoomToFit(); break;
    default:
      if (k === 's') doSplit();
      else if (k === 't') doAddText();
      else if (k === 'r') {
        const sh = [...state.selection].map(clipById).find(c => c && c.kind === 'shape');
        if (sh) {
          commit(); sh.lockRatio = !sh.lockRatio; emit('clipprops');
          toast(sh.lockRatio ? 'Aspect ratio locked' : 'Aspect ratio unlocked', 'info', 1400);
        }
      }
      else if (k === 'v') setTool('select');
      else if (k === 'c' || k === 'b') setTool('razor');
      else if (k === 'n') toggleSnap();
  }
});

// Buttons shouldn't keep keyboard focus (Space would re-click them).
document.addEventListener('mouseup', e => {
  const b = e.target.closest && e.target.closest('button');
  if (b) b.blur();
});

const ICON_PLAY = '<svg viewBox="0 0 24 24" class="fill"><path d="M7 4.5v15l13-7.5z"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 24 24" class="fill"><rect x="6" y="4.5" width="4" height="15" rx="1"/><rect x="14" y="4.5" width="4" height="15" rx="1"/></svg>';

// Handy for debugging from DevTools (F12).
window.montage = { state, emit, commit, importPaths, player, timeline, seek };

// ---------- automatic update notification ----------
let availableUpdate = null;
function showUpdateBadge(info) {
  if (!info || !info.latest) return;
  availableUpdate = info;
  $('btn-update-label').textContent = `Update v${info.latest}`;
  $('btn-update').hidden = false;

  try {
    if (localStorage.getItem('montage.dismissedBanner') !== info.latest) {
      $('update-banner-text').innerHTML = '';
      $('update-banner-text').append(
        el('strong', {}, `Montage v${info.latest} is available`),
        ` — you are using v${info.current}.`);
      $('update-banner').hidden = false;
    }
    if (localStorage.getItem('montage.notifiedVersion') !== info.latest) {
      localStorage.setItem('montage.notifiedVersion', info.latest);
      if (!document.querySelector('.modal-backdrop') && !player.playing) {
        openUpdateModal();
      } else {
        toast(`Montage v${info.latest} is available to download.`, 'info', 6000);
      }
    }
  } catch { /* ignore storage restrictions */ }
}
function openUpdateModal() {
  if (!availableUpdate) return;
  const root = $('modal-root');
  const close = () => { root.innerHTML = ''; document.removeEventListener('keydown', onKey, true); };
  const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);

  const closeIcon = el('button', {
    class: 'icon ghost modal-close', title: 'Close (Esc)',
    html: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>', onclick: close,
  });
  const specs = el('div', { class: 'export-specs' },
    el('div', { class: 'export-row' }, el('span', { class: 'k' }, 'Installed'), el('span', { class: 'v mono' }, `v${availableUpdate.current}`)),
    el('div', { class: 'export-row' }, el('span', { class: 'k' }, 'Latest'), el('span', { class: 'v mono' }, el('span', { class: 'export-dot copy' }), `v${availableUpdate.latest}`)));
  const body = el('div', { class: 'modal-body' },
    specs,
    el('p', { class: 'muted small', style: 'margin:10px 0 0' }, 'Download and run the latest installer to update Montage in place without losing your projects.'));
  if (availableUpdate.notes) {
    body.append(el('pre', { class: 'release-notes' }, availableUpdate.notes.slice(0, 800)));
  }
  const dlBtn = el('button', {
    class: 'primary',
    html: `<svg viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5"/><path d="M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2"/></svg>Download v${availableUpdate.latest}`,
    onclick: () => { window.api.openExternal(availableUpdate.url); close(); },
  });
  const relBtn = el('button', {
    class: 'ghost',
    onclick: () => { window.api.openExternal(availableUpdate.releaseUrl); },
  }, 'Release notes');
  const laterBtn = el('button', { class: 'ghost', onclick: close }, 'Later');
  const modal = el('div', { class: 'modal' },
    el('div', { class: 'modal-head' }, el('span', {}, `Montage v${availableUpdate.latest} available`), closeIcon),
    body,
    el('div', { class: 'modal-foot' }, relBtn, el('span', { class: 'spacer' }), laterBtn, dlBtn));
  root.append(el('div', { class: 'modal-backdrop', onclick: e => { if (e.target === e.currentTarget) close(); } }, modal));
}
async function manualCheckUpdate() {
  if (availableUpdate) { openUpdateModal(); return; }
  const btn = $('btn-check-update');
  const prev = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Checking…';
  try {
    const res = await window.api.checkUpdate();
    if (res && res.status === 'available' && res.update) {
      showUpdateBadge(res.update);
      openUpdateModal();
    } else if (res && res.status === 'up-to-date') {
      toast(`Montage v${res.current} is up to date.`, 'info', 2600);
    } else {
      toast('Could not check for updates right now.', 'error', 3000);
    }
  } catch {
    toast('Could not check for updates right now.', 'error', 3000);
  } finally {
    btn.disabled = false;
    btn.textContent = prev;
  }
}
$('btn-update').onclick = manualCheckUpdate;
$('btn-check-update').onclick = manualCheckUpdate;
window.api.getVersion().then(v => { $('btn-check-update').textContent = `v${v} · Check updates`; }).catch(() => {});
$('update-banner-notes').onclick = openUpdateModal;
$('update-banner-dl').onclick = () => { if (availableUpdate) window.api.openExternal(availableUpdate.url); };
$('update-banner-close').onclick = () => {
  $('update-banner').hidden = true;
  if (availableUpdate) { try { localStorage.setItem('montage.dismissedBanner', availableUpdate.latest); } catch {} }
};
window.api.onUpdate(showUpdateBadge);
window.api.getUpdate().then(showUpdateBadge).catch(() => {});

// Local automation (MCP) bridge — inert unless Montage was started with --automation.
installAutomation({ player, timeline, serialize, loadProject, seek });

window.api.setDirty(false);
emit('all');

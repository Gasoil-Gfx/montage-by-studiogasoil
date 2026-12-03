import {
  state, emit, commit, pushUndo, snapshot, q, frame, clipEnd, clipDur, mediaById, clipById, totalDuration,
  linkedOf, expandLinks, carveFor, splitClipGroup, addMediaClips, removeTrack, pickAudioTrack, isGraphic, isStill, MAX_TRACKS, EPS, activeXfade,
} from './store.js';
import { shapePresetById } from './graphics.js';
import { clamp, el, fmtTC } from './util.js';

const RULER = 28;
const GAP = 8;
const SNAP_PX = 9;
const EDGE_PX = 7;
const COLORS = {
  bg: '#0d0e11', rowA: '#131418', rowB: '#111216', ruler: '#15161b', tick: '#3e424d', text: '#8e94a2',
  video: '#1f8a4c', videoDark: '#166135', audio: '#127362', audioDark: '#0d4f43', wave: 'rgba(92,255,234,0.8)',
  textClip: '#3c5218', textClipDark: '#273610', shapeClip: '#3d3414', shapeClipDark: '#2a240e',
  sel: '#b6f53c', playhead: '#ff4d5a', snap: '#ffd400',
};

export class Timeline {
  constructor({ wrap, canvas, headers, hscroll, hinner, onImportFiles }) {
    this.wrap = wrap;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.headers = headers;
    this.hscroll = hscroll;
    this.hinner = hinner;
    this.onImportFiles = onImportFiles;
    this.zoom = 60; // px per second
    this.scrollX = 0;
    this.rowH = 48;
    this.drag = null;
    this.hover = null;
    this.snapAt = null;
    this.ghost = null;
    this.queued = false;
    this.imgCache = new Map();

    new ResizeObserver(() => this.layout()).observe(wrap);
    canvas.addEventListener('pointerdown', e => this.onDown(e));
    canvas.addEventListener('pointermove', e => this.onMove(e));
    canvas.addEventListener('pointerup', e => this.onUp(e));
    canvas.addEventListener('pointercancel', e => this.onUp(e));
    canvas.addEventListener('pointerleave', () => { if (!this.drag) { this.hover = null; this.invalidate(); } });
    canvas.addEventListener('dblclick', e => this.onDbl(e));
    canvas.addEventListener('wheel', e => this.onWheel(e), { passive: false });
    canvas.addEventListener('dragover', e => this.onDragOver(e));
    canvas.addEventListener('dragleave', () => { this.ghost = null; this.snapAt = null; this.invalidate(); });
    canvas.addEventListener('drop', e => this.onDrop(e));
    hscroll.addEventListener('scroll', () => {
      if (this.syncingScroll) return;
      this.scrollX = hscroll.scrollLeft;
      this.invalidate();
    });
    this.layout();
  }

  // ---------- geometry ----------
  get W() { return this.wrap.clientWidth; }
  tx(t) { return t * this.zoom - this.scrollX; }
  xt(x) { return (x + this.scrollX) / this.zoom; }

  rows() {
    const r = [];
    for (let i = state.tracks.video.length - 1; i >= 0; i--) r.push({ type: 'video', idx: i });
    for (let i = 0; i < state.tracks.audio.length; i++) r.push({ type: 'audio', idx: i });
    return r;
  }
  rowTop(type, idx) {
    const nv = state.tracks.video.length;
    if (type === 'video') return RULER + (nv - 1 - idx) * this.rowH;
    return RULER + nv * this.rowH + GAP + idx * this.rowH;
  }
  rowAt(y) {
    for (const r of this.rows()) {
      const top = this.rowTop(r.type, r.idx);
      if (y >= top && y < top + this.rowH) return r;
    }
    return null;
  }
  /** Nearest row of a given type for a y position (used while dragging). */
  nearestRow(type, y) {
    const n = state.tracks[type].length;
    let best = 0, bd = Infinity;
    for (let i = 0; i < n; i++) {
      const d = Math.abs(this.rowTop(type, i) + this.rowH / 2 - y);
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  layout() {
    const w = this.wrap.clientWidth, h = this.wrap.clientHeight;
    if (!w || !h) return;
    const n = state.tracks.video.length + state.tracks.audio.length;
    this.rowH = clamp(Math.floor((h - RULER - GAP - 2) / n), 30, 72);
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.canvas.style.width = w + 'px';
    this.canvas.style.height = h + 'px';
    this.buildHeaders();
    this.updateScroll();
    this.invalidate();
  }

  buildHeaders() {
    const H = this.headers;
    H.innerHTML = '';
    H.append(el('div', { class: 'tl-head-ruler', style: `height:${RULER}px` }));
    const nv = state.tracks.video.length;
    for (const r of this.rows()) {
      if (r.type === 'audio' && r.idx === 0) H.append(el('div', { style: `height:${GAP}px` }));
      const tr = state.tracks[r.type][r.idx];
      const name = (r.type === 'video' ? 'V' : 'A') + (r.idx + 1);
      const toggle = r.type === 'video'
        ? el('button', {
          class: 'th-btn' + (tr.hidden ? ' off' : ''), title: tr.hidden ? 'Show track' : 'Hide track',
          html: tr.hidden ? ICON.eyeOff : ICON.eye,
          onclick: () => { commit(); tr.hidden = !tr.hidden; emit('tracks'); },
        })
        : el('button', {
          class: 'th-btn' + (tr.muted ? ' off' : ''), title: tr.muted ? 'Unmute track' : 'Mute track',
          html: tr.muted ? ICON.mute : ICON.speaker,
          onclick: () => { commit(); tr.muted = !tr.muted; emit('tracks'); },
        });
      const empty = !state.clips.some(c => c.type === r.type && c.track === r.idx);
      const canRemove = empty && state.tracks[r.type].length > 1;
      const rm = el('button', {
        class: 'th-btn rm', title: canRemove ? 'Remove empty track' : 'Only empty tracks can be removed',
        disabled: !canRemove, html: ICON.x,
        onclick: () => { if (removeTrack(r.type, r.idx)) { emit('tracks'); } },
      });
      H.append(el('div', { class: `tl-head ${r.type}`, style: `height:${this.rowH}px` },
        el('span', { class: 'th-name' }, name), toggle, rm));
    }
    void nv;
  }

  updateScroll() {
    const content = Math.max((totalDuration() + 30) * this.zoom, this.W + this.scrollX);
    this.hinner.style.width = content + 'px';
    this.syncingScroll = true;
    this.hscroll.scrollLeft = this.scrollX;
    this.syncingScroll = false;
  }

  setScroll(x) {
    this.scrollX = Math.max(0, x);
    this.updateScroll();
    this.invalidate();
  }

  setZoom(z, anchorX = this.W / 2) {
    const t = this.xt(anchorX);
    this.zoom = clamp(z, 0.5, state.project.fps * 30);
    this.scrollX = Math.max(0, t * this.zoom - anchorX);
    this.updateScroll();
    this.invalidate();
    emit('zoom');
  }

  zoomToFit() {
    const d = totalDuration() || 30;
    this.scrollX = 0;
    this.setZoom((this.W - 40) / d, 0);
  }

  /** Keep the playhead on screen during playback / stepping. */
  follow() {
    const x = this.tx(state.playhead);
    if (x > this.W - 30 || x < 0) this.setScroll(state.playhead * this.zoom - (x < 0 ? this.W * 0.2 : 40));
  }

  invalidate() {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => { this.queued = false; this.draw(); });
  }

  // ---------- drawing ----------
  draw() {
    const ctx = this.ctx, dpr = window.devicePixelRatio || 1;
    const W = this.W, H = this.wrap.clientHeight;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, W, H);

    // rows
    for (const r of this.rows()) {
      const y = this.rowTop(r.type, r.idx);
      ctx.fillStyle = r.idx % 2 ? COLORS.rowA : COLORS.rowB;
      ctx.fillRect(0, y, W, this.rowH);
      ctx.fillStyle = 'rgba(255,255,255,0.03)';
      ctx.fillRect(0, y + this.rowH - 1, W, 1);
      const tr = state.tracks[r.type][r.idx];
      if (tr.hidden || tr.muted) { ctx.fillStyle = 'rgba(0,0,0,0.25)'; ctx.fillRect(0, y, W, this.rowH); }
    }
    // end-of-timeline shade
    const endX = this.tx(totalDuration());
    if (endX < W) { ctx.fillStyle = 'rgba(0,0,0,0.18)'; ctx.fillRect(Math.max(0, endX), RULER, W, H); }

    // clips
    for (const c of state.clips) this.drawClip(c);

    // drop ghost
    if (this.ghost) {
      const g = this.ghost;
      for (const part of g.parts) {
        const y = this.rowTop(part.type, part.idx);
        ctx.fillStyle = part.type === 'video' ? 'rgba(91,140,255,0.35)' : 'rgba(35,148,106,0.4)';
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        roundRect(ctx, this.tx(g.start), y + 3, g.dur * this.zoom, this.rowH - 6, 5);
        ctx.fill(); ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // razor hover line
    if (state.tool === 'razor' && this.hover && this.hover.clip && !this.drag) {
      const x = Math.round(this.tx(this.hover.t)) + 0.5;
      const c = this.hover.clip;
      ctx.strokeStyle = '#fff';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      for (const g of linkedOf(c)) {
        const y = this.rowTop(g.type, g.track);
        ctx.moveTo(x, y + 2); ctx.lineTo(x, y + this.rowH - 2);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    this.drawRuler(W);

    // snap indicator
    if (this.snapAt !== null) {
      const x = Math.round(this.tx(this.snapAt)) + 0.5;
      ctx.strokeStyle = COLORS.snap;
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, RULER); ctx.lineTo(x, H); ctx.stroke();
    }

    // playhead
    const px = Math.round(this.tx(state.playhead)) + 0.5;
    if (px >= -10 && px <= W + 10) {
      ctx.strokeStyle = COLORS.playhead;
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(px, RULER - 6); ctx.lineTo(px, H); ctx.stroke();
      ctx.fillStyle = COLORS.playhead;
      ctx.beginPath();
      ctx.moveTo(px - 6, 4); ctx.lineTo(px + 6, 4); ctx.lineTo(px + 6, RULER - 10); ctx.lineTo(px, RULER - 4); ctx.lineTo(px - 6, RULER - 10);
      ctx.closePath(); ctx.fill();
    }
  }

  drawRuler(W) {
    const ctx = this.ctx, fps = state.project.fps;
    ctx.fillStyle = COLORS.ruler;
    ctx.fillRect(0, 0, W, RULER);
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.fillRect(0, RULER - 1, W, 1);
    const steps = [1 / fps, 2 / fps, 5 / fps, 10 / fps, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
    const major = steps.find(s => s * this.zoom >= 90) || 3600;
    const minorDiv = major <= 1 / fps * 10 ? (major * fps >= 5 ? 5 : major * fps) : (major === 15 || major === 30 ? 3 : major >= 60 ? 6 : 5);
    const minor = major / minorDiv;
    const t0 = Math.floor(this.xt(0) / minor) * minor;
    const t1 = this.xt(W);
    ctx.strokeStyle = COLORS.tick;
    ctx.fillStyle = COLORS.text;
    ctx.font = '10px ui-monospace, Menlo, Consolas, monospace';
    ctx.textBaseline = 'top';
    ctx.beginPath();
    for (let i = 0, t = t0; t <= t1 + minor; i++, t = t0 + i * minor) {
      if (t < -EPS) continue;
      const x = Math.round(this.tx(t)) + 0.5;
      const isMajor = Math.abs(t / major - Math.round(t / major)) < 1e-4;
      ctx.moveTo(x, isMajor ? RULER - 12 : RULER - 6);
      ctx.lineTo(x, RULER - 1);
      if (isMajor) ctx.fillText(this.label(t, major), x + 3, 4);
    }
    ctx.stroke();
  }

  label(t, major) {
    const fps = state.project.fps;
    if (major < 1) return fmtTC(t, fps).slice(3);
    const s = Math.round(t);
    const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, sec = s % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(sec).padStart(2, '0');
  }

  image(src) {
    let img = this.imgCache.get(src);
    if (!img) {
      img = new Image();
      img.onload = () => this.invalidate();
      img.src = src;
      this.imgCache.set(src, img);
    }
    return img.complete && img.naturalWidth ? img : null;
  }

  drawClip(c) {
    const ctx = this.ctx;
    const m = mediaById(c.mediaId);
    const x = this.tx(c.start), w = clipDur(c) * this.zoom;
    const W = this.W;
    if (x > W || x + w < 0) return;
    const y = this.rowTop(c.type, c.track) + 2, h = this.rowH - 4;
    const sel = state.selection.has(c.id);
    const isV = c.type === 'video';
    const isTxt = c.kind === 'text';
    const isShp = c.kind === 'shape';
    ctx.save();
    roundRect(ctx, x, y, Math.max(w, 2), h, 5);
    if (isTxt) ctx.fillStyle = sel ? COLORS.textClip : COLORS.textClipDark;
    else if (isShp) ctx.fillStyle = sel ? COLORS.shapeClip : COLORS.shapeClipDark;
    else ctx.fillStyle = isV ? (sel ? COLORS.video : COLORS.videoDark) : (sel ? COLORS.audio : COLORS.audioDark);
    ctx.fill();
    ctx.clip();

    const labelH = 16;
    if (isV && !isTxt && !isShp && m && m.thumbs && m.thumbs.length) {
      const th = h - labelH;
      const aspect = m.width && m.height ? m.width / m.height : 16 / 9;
      const tw = Math.max(20, th * aspect);
      const startPx = Math.max(x, x + Math.floor((0 - x) / tw) * tw);
      ctx.globalAlpha = 0.9;
      for (let px = startPx; px < Math.min(x + w, W); px += tw) {
        const st = c.in + (px - x + tw / 2) / this.zoom;
        let best = m.thumbs[0];
        for (const t of m.thumbs) if (Math.abs(t.t - st) < Math.abs(best.t - st)) best = t;
        const img = this.image(best.src);
        if (img) ctx.drawImage(img, px, y + labelH, tw, th);
      }
      ctx.globalAlpha = 1;
    }
    if (isTxt) {
      ctx.fillStyle = '#b6f53c';
      ctx.fillRect(x, y, w, 2);
      const snippet = String(c.text || '').replace(/\s+/g, ' ').trim() || '(empty text)';
      ctx.fillStyle = 'rgba(244,245,247,0.85)';
      ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillText(snippet, Math.max(x, 0) + 8, y + labelH + (h - labelH) / 2);
    }
    if (isShp) {
      ctx.fillStyle = c.fillEnabled !== false ? (c.fill || '#ffd400') : (c.strokeColor || '#f4f5f7');
      ctx.fillRect(x, y, w, 2);
      const swX = Math.max(x, 0) + 12, swY = y + labelH + (h - labelH) / 2;
      ctx.beginPath();
      ctx.arc(swX, swY, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(244,245,247,0.82)';
      ctx.font = '500 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${shapePresetById(c.shape).label} (${c.w}×${c.h})`, swX + 10, swY);
    }
    if (!isV && m && m.peaks) {
      const { rate, data } = m.peaks;
      const top = y + labelH - 2, hh = h - labelH + 2, mid = top + hh / 2;
      const gain = Math.min(c.volume, 2);
      ctx.fillStyle = COLORS.wave;
      const x0 = Math.max(0, Math.floor(x)), x1 = Math.min(W, Math.ceil(x + w));
      const dur = clipDur(c);
      for (let px = x0; px < x1; px++) {
        const t0 = c.in + (px - x) / this.zoom;
        const t1 = t0 + 1 / this.zoom;
        const i0 = Math.max(0, Math.floor(t0 * rate)), i1 = Math.min(data.length, Math.max(i0 + 1, Math.ceil(t1 * rate)));
        let mx = 0;
        for (let i = i0; i < i1; i++) if (data[i] > mx) mx = data[i];
        let g = gain;
        const local = t0 - c.in;
        if (c.fadeIn > 0 && local < c.fadeIn) g *= local / c.fadeIn;
        if (c.fadeOut > 0 && local > dur - c.fadeOut) g *= Math.max(0, (dur - local) / c.fadeOut);
        const a = Math.max(0.5, (mx / 255) * (hh / 2 - 1) * Math.min(1, g));
        ctx.fillRect(px, mid - a, 1, a * 2);
      }
    }
    // fades (supported on both sound AND visual/text/shape clips)
    if (c.fadeIn > 0 || c.fadeOut > 0) {
      ctx.fillStyle = 'rgba(0,0,0,0.42)';
      if (c.fadeIn > 0) {
        const fw = Math.min(w, c.fadeIn * this.zoom);
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + fw, y); ctx.lineTo(x, y + h); ctx.fill();
      }
      if (c.fadeOut > 0) {
        const fw = Math.min(w, c.fadeOut * this.zoom);
        ctx.beginPath(); ctx.moveTo(x + w, y); ctx.lineTo(x + w - fw, y); ctx.lineTo(x + w, y + h); ctx.fill();
      }
    }

    // crossfade into this clip: a lime bow-tie over the blend
    const xf = isV && !isTxt && !isShp ? activeXfade(c) : 0;
    if (xf > 0) {
      const fw = Math.min(w, xf * this.zoom);
      ctx.fillStyle = 'rgba(182,245,60,0.22)';
      ctx.fillRect(x, y, fw, h);
      ctx.strokeStyle = 'rgba(182,245,60,0.9)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x, y + 1); ctx.lineTo(x + fw, y + h - 1);
      ctx.moveTo(x, y + h - 1); ctx.lineTo(x + fw, y + 1);
      ctx.stroke();
    }

    // label strip
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fillRect(x, y, w, labelH);
    ctx.fillStyle = '#fff';
    ctx.font = '11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textBaseline = 'middle';
    let label = isTxt ? 'Text' : isShp ? shapePresetById(c.shape).label : (m ? m.name : '(missing)');
    const tags = [];
    if (isV && !isTxt && !isShp && c.crop && (c.crop.l || c.crop.t || c.crop.r || c.crop.b)) tags.push('crop');
    if (isV && !isTxt && !isShp && (c.scale !== 1 || c.x || c.y)) tags.push('xform');
    if (isV && c.opacity !== undefined && c.opacity < 0.999) tags.push(Math.round(c.opacity * 100) + '%');
    if (xf > 0) tags.push('crossfade');
    if (c.fadeIn > 0 || c.fadeOut > 0) tags.push('fade');
    if (!isV && c.volume !== 1) tags.push(Math.round(c.volume * 100) + '%');
    if (tags.length) label = `[${tags.join(' ')}] ${label}`;
    let tx = Math.max(x, 0) + 6;
    if (c.linkId) {
      ctx.strokeStyle = 'rgba(255,255,255,0.75)';
      ctx.lineWidth = 1.2;
      ctx.strokeRect(tx, y + 5, 5, 6);
      ctx.strokeRect(tx + 3.5, y + 5, 5, 6);
      tx += 13;
    }
    ctx.fillText(label, tx, y + labelH / 2 + 1);
    if (!isGraphic(c) && m && m.missing) { ctx.fillStyle = 'rgba(255,60,60,0.35)'; ctx.fillRect(x, y, w, h); }
    ctx.restore();

    ctx.lineWidth = sel ? 2 : 1;
    ctx.strokeStyle = sel ? COLORS.sel : 'rgba(0,0,0,0.5)';
    roundRect(ctx, x + 0.5, y + 0.5, Math.max(w - 1, 1), h - 1, 5);
    ctx.stroke();

    // trim handles on hover
    if (this.hover && this.hover.clip === c && this.hover.edge && state.tool === 'select') {
      ctx.fillStyle = COLORS.snap;
      if (this.hover.edge === 'left') ctx.fillRect(x, y, 3, h);
      else ctx.fillRect(x + w - 3, y, 3, h);
    }
  }

  // ---------- hit testing & snapping ----------
  local(e) {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  hitClip(x, y) {
    const r = this.rowAt(y);
    if (!r) return null;
    const t = this.xt(x);
    const c = state.clips.find(c => c.type === r.type && c.track === r.idx && t >= c.start && t < clipEnd(c));
    let edge = null;
    // edges also catch slightly outside the clip
    const near = state.clips.filter(c => c.type === r.type && c.track === r.idx);
    for (const n of near) {
      const xs = this.tx(n.start), xe = this.tx(clipEnd(n));
      const wide = xe - xs > EDGE_PX * 3;
      if (wide && Math.abs(x - xs) <= EDGE_PX && (!c || c === n)) return { clip: n, edge: 'left' };
      if (wide && Math.abs(x - xe) <= EDGE_PX && (!c || c === n)) return { clip: n, edge: 'right' };
    }
    return c ? { clip: c, edge } : null;
  }

  snapPoints(exclude) {
    const pts = [0, state.playhead];
    for (const c of state.clips) {
      if (exclude && exclude.has(c.id)) continue;
      pts.push(c.start, clipEnd(c));
    }
    return pts;
  }

  /** Returns adjustment (seconds) to snap any of `edges` onto a snap point, or 0. */
  snapDelta(edges, exclude) {
    if (!state.snap) { this.snapAt = null; return 0; }
    const pts = this.snapPoints(exclude);
    let best = null;
    for (const e of edges) for (const p of pts) {
      const d = p - e;
      if (Math.abs(d) * this.zoom <= SNAP_PX && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, p };
    }
    this.snapAt = best ? best.p : null;
    return best ? best.d : 0;
  }

  // ---------- pointer interaction ----------
  onDown(e) {
    if (e.button !== 0) return;
    const { x, y } = this.local(e);
    this.canvas.setPointerCapture(e.pointerId);
    if (y < RULER) {
      this.drag = { mode: 'scrub' };
      this.scrubTo(x);
      return;
    }
    const hit = this.hitClip(x, y);
    if (state.tool === 'razor') {
      if (hit) {
        const t = q(this.xt(x) + this.snapDelta([this.xt(x)]));
        commit();
        splitClipGroup(hit.clip, t, e.altKey);
        this.snapAt = null;
        emit('clips');
      }
      return;
    }
    if (!hit) {
      if (!e.shiftKey && !e.ctrlKey && !e.metaKey) { state.selection.clear(); emit('selection'); }
      this.drag = { mode: 'marquee-none' };
      return;
    }
    const c = hit.clip;
    const group = e.altKey ? [c] : linkedOf(c);
    if (e.ctrlKey || e.metaKey || e.shiftKey) {
      const on = !state.selection.has(c.id);
      for (const g of group) on ? state.selection.add(g.id) : state.selection.delete(g.id);
    } else if (!state.selection.has(c.id)) {
      state.selection = new Set(group.map(g => g.id));
    }
    emit('selection');

    const before = snapshot();
    if (hit.edge) {
      const edgeT = hit.edge === 'left' ? c.start : clipEnd(c);
      const targets = e.altKey ? [c] : linkedOf(c).filter(g =>
        Math.abs((hit.edge === 'left' ? g.start : clipEnd(g)) - edgeT) < EPS * 10);
      this.drag = { mode: 'trim', edge: hit.edge, clip: c, targets, x0: x, before, orig: origOf(targets), changed: false };
    } else {
      if (!state.selection.has(c.id)) return;
      const ids = e.altKey ? new Set(state.selection) : expandLinks(state.selection);
      const targets = [...ids].map(clipById).filter(Boolean);
      this.drag = { mode: 'move', clip: c, targets, x0: x, y0: y, before, orig: origOf(targets), changed: false };
    }
  }

  onMove(e) {
    const { x, y } = this.local(e);
    const d = this.drag;
    if (!d) {
      if (y < RULER) { this.hover = null; this.canvas.style.cursor = 'pointer'; this.invalidate(); return; }
      const hit = this.hitClip(x, y);
      this.hover = hit ? { ...hit, t: q(this.xt(x)) } : null;
      if (state.tool === 'razor') this.canvas.style.cursor = hit ? 'crosshair' : 'default';
      else this.canvas.style.cursor = hit ? (hit.edge ? 'ew-resize' : 'grab') : 'default';
      this.invalidate();
      return;
    }
    if (d.mode === 'scrub') { this.scrubTo(x); return; }
    if (d.mode === 'move') this.moveDrag(d, x, y);
    else if (d.mode === 'trim') this.trimDrag(d, x);
  }

  onUp() {
    const d = this.drag;
    this.drag = null;
    this.snapAt = null;
    if (!d) return;
    if ((d.mode === 'move' || d.mode === 'trim') && d.changed) {
      pushUndo(d.before);
      carveFor(d.targets.filter(t => state.clips.includes(t)));
      emit('clips');
    }
    this.canvas.style.cursor = 'default';
    this.invalidate();
  }

  onDbl(e) {
    const { x, y } = this.local(e);
    if (y < RULER) return;
    const hit = this.hitClip(x, y);
    if (hit) { state.playhead = q(this.xt(x)); emit('playhead'); }
  }

  scrubTo(x) {
    let t = Math.max(0, this.xt(x));
    if (state.snap) {
      let best = null;
      for (const p of this.snapPoints()) {
        if (p === state.playhead) continue;
        const dd = Math.abs(p - t) * this.zoom;
        if (dd <= SNAP_PX && (!best || dd < best.dd)) best = { p, dd };
      }
      if (best) t = best.p;
    }
    state.playhead = q(t);
    emit('seek');
  }

  moveDrag(d, x, y) {
    let dt = (x - d.x0) / this.zoom;
    const ex = new Set(d.targets.map(t => t.id));
    const edges = [];
    for (const t of d.targets) { const o = d.orig.get(t.id); edges.push(o.start + dt, o.start + dt + (o.out - o.in)); }
    dt += this.snapDelta(edges, ex);
    const minStart = Math.min(...d.targets.map(t => d.orig.get(t.id).start));
    if (minStart + dt < 0) { dt = -minStart; }
    dt = q(dt);

    // vertical: change track for clips of the grabbed type
    const type = d.clip.type;
    const o0 = d.orig.get(d.clip.id);
    let dTrack = this.nearestRow(type, y) - o0.track;
    const n = state.tracks[type].length;
    for (const t of d.targets) {
      if (t.type !== type) continue;
      const tr = d.orig.get(t.id).track;
      dTrack = clamp(dTrack, -tr, n - 1 - tr);
    }
    for (const t of d.targets) {
      const o = d.orig.get(t.id);
      t.start = q(o.start + dt);
      t.track = t.type === type ? o.track + dTrack : o.track;
    }
    d.changed = dt !== 0 || dTrack !== 0;
    this.canvas.style.cursor = 'grabbing';
    emit('drag');
  }

  trimDrag(d, x) {
    let dt = (x - d.x0) / this.zoom;
    const o = d.orig.get(d.clip.id);
    const f = frame();
    const ex = new Set(d.targets.map(t => t.id));
    if (d.edge === 'left') {
      dt += this.snapDelta([o.start + dt], ex);
      for (const t of d.targets) {
        const ot = d.orig.get(t.id);
        if (isStill(t)) dt = Math.max(dt, -ot.start);
        else dt = Math.max(dt, -ot.in, -ot.start);
        dt = Math.min(dt, (ot.out - ot.in) - f);
      }
      dt = q(dt);
      for (const t of d.targets) {
        const ot = d.orig.get(t.id);
        t.start = ot.start + dt;
        if (isStill(t)) { t.in = 0; t.out = Math.max(f, (ot.out - ot.in) - dt); }
        else t.in = ot.in + dt;
      }
    } else {
      dt += this.snapDelta([o.start + (o.out - o.in) + dt], ex);
      for (const t of d.targets) {
        const ot = d.orig.get(t.id);
        if (!isStill(t)) {
          const m = mediaById(t.mediaId);
          if (m) dt = Math.min(dt, m.duration - ot.out);
        }
        dt = Math.max(dt, -(ot.out - ot.in) + f);
      }
      dt = q(dt);
      for (const t of d.targets) {
        const ot = d.orig.get(t.id);
        if (isStill(t)) {
          t.out = Math.max(f, ot.out + dt);
        } else {
          const m = mediaById(t.mediaId);
          t.out = Math.min(m ? m.duration : Infinity, ot.out + dt);
        }
      }
    }
    for (const t of d.targets) {
      if (t.fadeIn !== undefined) {
        const dur = t.out - t.in;
        t.fadeIn = Math.min(t.fadeIn, dur); t.fadeOut = Math.min(t.fadeOut, dur - t.fadeIn);
      }
    }
    d.changed = dt !== 0;
    emit('drag');
  }

  onWheel(e) {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const { x } = this.local(e);
      this.setZoom(this.zoom * Math.pow(1.0015, -e.deltaY), x);
    } else {
      this.setScroll(this.scrollX + (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY));
    }
  }

  // ---------- drag & drop from the media bin / OS ----------
  dropTarget(e, media) {
    const { x, y } = this.local(e);
    const r = this.rowAt(y) || (y < RULER ? { type: 'video', idx: state.tracks.video.length - 1 } : { type: 'audio', idx: state.tracks.audio.length - 1 });
    let type = r.type, idx = r.idx;
    if (type === 'video' && !media.hasVideo) { type = 'audio'; idx = 0; }
    let start = Math.max(0, this.xt(x));
    const dur = media.duration;
    start += this.snapDelta([start, start + dur]);
    start = q(Math.max(0, start));
    const parts = [];
    if (media.hasVideo && type === 'video') parts.push({ type: 'video', idx });
    if (media.hasAudio) parts.push({ type: 'audio', idx: type === 'audio' ? idx : pickAudioTrack(Math.min(idx, state.tracks.audio.length - 1), start, dur) });
    if (!parts.length) parts.push({ type: 'video', idx: 0 });
    return { type, idx, start, dur, parts };
  }

  onDragOver(e) {
    const types = [...e.dataTransfer.types];
    if (!types.includes('application/x-montage-media') && !types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    const id = window.__dragMediaId;
    const media = id && mediaById(id);
    if (media) { this.ghost = this.dropTarget(e, media); this.invalidate(); }
  }

  async onDrop(e) {
    e.preventDefault();
    e.stopPropagation();
    this.ghost = null;
    const id = e.dataTransfer.getData('application/x-montage-media');
    if (id) {
      const media = mediaById(id);
      if (media) {
        const t = this.dropTarget(e, media);
        commit();
        const created = addMediaClips(media, t.type, t.idx, t.start);
        state.selection = new Set(created.map(c => c.id));
        emit('clips');
      }
    } else if (e.dataTransfer.files.length) {
      const pos = { ...this.local(e) };
      const fake = { clientX: e.clientX, clientY: e.clientY };
      const imported = await this.onImportFiles([...e.dataTransfer.files]);
      let start = Math.max(0, this.xt(pos.x));
      if (imported.length) commit();
      for (const media of imported) {
        const t = this.dropTarget(fake, media);
        addMediaClips(media, t.type, t.idx, start);
        start = q(start + media.duration);
      }
      if (imported.length) emit('clips');
    }
    this.snapAt = null;
    this.invalidate();
  }
}

function origOf(targets) {
  const m = new Map();
  for (const t of targets) m.set(t.id, { start: t.start, in: t.in, out: t.out, track: t.track });
  return m;
}

function roundRect(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export const ICON = {
  eye: '<svg viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  eyeOff: '<svg viewBox="0 0 24 24"><path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.2M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7a9.6 9.6 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>',
  speaker: '<svg viewBox="0 0 24 24"><path d="M11 5L6 9H2v6h4l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/></svg>',
  mute: '<svg viewBox="0 0 24 24"><path d="M11 5L6 9H2v6h4l5 4V5z"/><path d="M23 9l-6 6M17 9l6 6"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
};

export { MAX_TRACKS };

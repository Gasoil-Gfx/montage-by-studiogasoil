import {
  state, emit, commit, clipAt, nextClipAfter, mediaById, clipGeometry, totalDuration, q, selectedClips, clampScale,
} from './store.js';
import { clamp, setStatus, toast } from './util.js';

const MAX_PREVIEW_W = 1280;

export class Player {
  constructor(frameEl, canvas, overlay, pool) {
    this.frameEl = frameEl;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.overlay = overlay;
    this.octx = overlay.getContext('2d');
    this.pool = pool;
    this.els = new Map();
    this.playing = false;
    this.drawQueued = false;
    this.drag = null;

    new ResizeObserver(() => this.layout()).observe(frameEl.parentElement);
    overlay.addEventListener('pointerdown', e => this.onDown(e));
    overlay.addEventListener('pointermove', e => this.onMove(e));
    overlay.addEventListener('pointerup', e => this.onUp(e));
    overlay.addEventListener('pointercancel', e => this.onUp(e));
    this.layout();
  }

  // ---------- layout ----------
  layout() {
    const P = state.project;
    const box = this.frameEl.parentElement;
    const bw = box.clientWidth - 24, bh = box.clientHeight - 24;
    if (bw <= 0 || bh <= 0) return;
    const s = Math.min(bw / P.width, bh / P.height);
    const cw = Math.max(1, Math.floor(P.width * s)), ch = Math.max(1, Math.floor(P.height * s));
    this.frameEl.style.width = cw + 'px';
    this.frameEl.style.height = ch + 'px';
    const dpr = window.devicePixelRatio || 1;
    const iw = Math.min(P.width, MAX_PREVIEW_W, Math.round(cw * dpr));
    this.canvas.width = iw;
    this.canvas.height = Math.round(iw * P.height / P.width);
    this.overlay.width = Math.round(cw * dpr);
    this.overlay.height = Math.round(ch * dpr);
    this.requestDraw();
  }

  // ---------- media elements ----------
  key(c) { return `${c.type}${c.track}:${c.mediaId}`; }

  elFor(c) {
    const m = mediaById(c.mediaId);
    if (!m || m.missing) return null;
    const src = m.previewUrl || m.url;
    const k = this.key(c);
    let e = this.els.get(k);
    if (e && e.dataset.src !== src) { e.src = src; e.dataset.src = src; }
    if (!e) {
      e = document.createElement(c.type === 'video' ? 'video' : 'audio');
      e.preload = 'auto';
      e.muted = c.type === 'video';
      e.playsInline = true;
      e.dataset.src = src;
      e.src = src;
      e.addEventListener('seeked', () => this.requestDraw());
      e.addEventListener('loadeddata', () => this.requestDraw());
      e.addEventListener('error', () => this.onMediaError(m));
      this.pool.append(e);
      this.els.set(k, e);
    }
    return e;
  }

  async onMediaError(m) {
    if (m.previewUrl || m.proxying) return;
    m.proxying = true;
    setStatus(`Preparing preview for “${m.name}”…`);
    try {
      m.previewUrl = await window.api.proxy(m.path, m.hasVideo);
      for (const e of this.els.values()) if (e.dataset.src === m.url) { e.dataset.src = m.previewUrl; e.src = m.previewUrl; }
      this.refresh();
    } catch (err) {
      toast(`Can't preview “${m.name}”. It may still export fine.`, 'error');
    } finally {
      m.proxying = false;
      setStatus('');
    }
  }

  /** Drop elements for media that's no longer used (e.g. after New project). */
  purge() {
    for (const [k, e] of this.els) {
      const mediaId = k.split(':')[1];
      if (!mediaById(mediaId)) { e.pause(); e.removeAttribute('src'); e.load(); e.remove(); this.els.delete(k); }
    }
  }

  // ---------- sync & playback ----------
  sync(t) {
    const active = new Set();
    for (const type of ['video', 'audio']) {
      state.tracks[type].forEach((tr, idx) => {
        if (type === 'video' && tr.hidden) return;
        const c = clipAt(type, idx, t);
        if (c) {
          const e = this.elFor(c);
          if (!e) return;
          active.add(e);
          const target = c.in + (t - c.start);
          if (type === 'audio') {
            const local = t - c.start, dur = c.out - c.in;
            let g = c.volume;
            if (c.fadeIn > 0 && local < c.fadeIn) g *= local / c.fadeIn;
            if (c.fadeOut > 0 && local > dur - c.fadeOut) g *= Math.max(0, (dur - local) / c.fadeOut);
            e.volume = tr.muted ? 0 : clamp(g, 0, 1);
          }
          if (this.playing) {
            if (e.paused) {
              if (Math.abs(e.currentTime - target) > 0.04) e.currentTime = target;
              e.play().catch(() => {});
            } else {
              const drift = e.currentTime - target;
              if (Math.abs(drift) > 0.3) { e.currentTime = target; e.playbackRate = 1; }
              else e.playbackRate = clamp(1 - drift * 2, 0.9, 1.1);
            }
          } else {
            if (!e.paused) e.pause();
            if (Math.abs(e.currentTime - target) > 0.25 / state.project.fps) e.currentTime = target;
          }
        }
        // Pre-roll the next clip so cuts are smooth.
        const n = nextClipAfter(type, idx, t);
        if (n && n.start - t < 1.0) {
          const ne = this.elFor(n);
          if (ne && !active.has(ne) && ne.paused && Math.abs(ne.currentTime - n.in) > 0.05) ne.currentTime = n.in;
        }
      });
    }
    for (const e of this.els.values()) if (!active.has(e) && !e.paused) e.pause();
  }

  play() {
    const end = totalDuration();
    if (!end) return;
    if (state.playhead >= end - 1e-3) state.playhead = 0;
    this.playing = true;
    this.t0 = state.playhead;
    this.wall0 = performance.now();
    emit('playstate');
    const tick = () => {
      if (!this.playing) return;
      let t = this.t0 + (performance.now() - this.wall0) / 1000;
      const end = totalDuration();
      if (t >= end) { t = end; state.playhead = t; this.pause(); return; }
      state.playhead = t;
      this.sync(t);
      this.draw();
      emit('playhead');
      requestAnimationFrame(tick);
    };
    this.sync(state.playhead);
    requestAnimationFrame(tick);
  }

  pause() {
    if (!this.playing) return;
    this.playing = false;
    for (const e of this.els.values()) { e.pause(); e.playbackRate = 1; }
    state.playhead = q(state.playhead);
    emit('playstate');
    emit('playhead');
  }

  toggle() { this.playing ? this.pause() : this.play(); }

  /** Re-sync after an edit or seek while paused. */
  refresh() {
    if (this.playing) {
      // Edits during playback: restart clock at current position.
      this.t0 = state.playhead; this.wall0 = performance.now();
      return;
    }
    this.sync(state.playhead);
    this.requestDraw();
  }

  requestDraw() {
    if (this.drawQueued) return;
    this.drawQueued = true;
    requestAnimationFrame(() => { this.drawQueued = false; this.draw(); });
  }

  // ---------- drawing ----------
  cropClip() {
    if (!state.cropMode) return null;
    const [c] = selectedClips('video');
    return c || null;
  }

  draw() {
    const ctx = this.ctx, W = this.canvas.width, H = this.canvas.height;
    const k = W / state.project.width;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    const cc = this.cropClip();
    if (cc) {
      this.drawCropSource(cc);
    } else {
      state.tracks.video.forEach((tr, idx) => {
        if (tr.hidden) return;
        const c = clipAt('video', idx, state.playhead);
        if (!c) return;
        const e = this.els.get(this.key(c));
        if (!e || e.readyState < 2 || !e.videoWidth) return;
        const g = clipGeometry(c, e.videoWidth, e.videoHeight);
        ctx.drawImage(e, g.sx, g.sy, g.sw, g.sh, g.dx * k, g.dy * k, g.dw * k, g.dh * k);
      });
    }
    this.drawOverlay();
  }

  /** Source frame layout while editing a crop: the whole uncropped frame, fitted. */
  sourceBox(c) {
    const m = mediaById(c.mediaId);
    const e = this.els.get(this.key(c));
    const sw = (e && e.videoWidth) || m.width, sh = (e && e.videoHeight) || m.height;
    const W = this.overlay.width, H = this.overlay.height;
    const s = Math.min(W / sw, H / sh) * 0.92;
    const w = sw * s, h = sh * s;
    return { x: (W - w) / 2, y: (H - h) / 2, w, h, sw, sh, e };
  }

  drawCropSource(c) {
    // make sure the frame at the playhead (clamped into the clip) is shown
    const e = this.elFor(c);
    if (!e) return;
    const t = clamp(state.playhead, c.start, c.start + (c.out - c.in) - 1e-3);
    const target = c.in + (t - c.start);
    if (!this.playing && Math.abs(e.currentTime - target) > 0.25 / state.project.fps) e.currentTime = target;
    if (e.readyState < 2 || !e.videoWidth) return;
    const b = this.sourceBox(c);
    const r = this.canvas.width / this.overlay.width;
    this.ctx.drawImage(e, b.x * r, b.y * r, b.w * r, b.h * r);
  }

  drawOverlay() {
    const o = this.octx, W = this.overlay.width, H = this.overlay.height;
    o.clearRect(0, 0, W, H);
    const dpr = window.devicePixelRatio || 1;
    const cc = this.cropClip();
    if (cc) {
      const b = this.sourceBox(cc), cr = cc.crop;
      const rx = b.x + cr.l * b.w, ry = b.y + cr.t * b.h;
      const rw = b.w * (1 - cr.l - cr.r), rh = b.h * (1 - cr.t - cr.b);
      o.fillStyle = 'rgba(0,0,0,0.6)';
      o.beginPath();
      o.rect(0, 0, W, H);
      o.rect(rx, ry, rw, rh);
      o.fill('evenodd');
      o.strokeStyle = '#ffcc33';
      o.lineWidth = 2 * dpr;
      o.strokeRect(rx, ry, rw, rh);
      // thirds
      o.strokeStyle = 'rgba(255,204,51,0.35)';
      o.lineWidth = 1 * dpr;
      o.beginPath();
      for (let i = 1; i < 3; i++) {
        o.moveTo(rx + rw * i / 3, ry); o.lineTo(rx + rw * i / 3, ry + rh);
        o.moveTo(rx, ry + rh * i / 3); o.lineTo(rx + rw, ry + rh * i / 3);
      }
      o.stroke();
      o.fillStyle = '#ffcc33';
      for (const [hx, hy] of this.cropHandles(rx, ry, rw, rh)) o.fillRect(hx - 5 * dpr, hy - 5 * dpr, 10 * dpr, 10 * dpr);
      o.font = `${12 * dpr}px system-ui, sans-serif`;
      o.fillStyle = '#ffcc33';
      o.fillText(`Crop ${Math.round(rw / b.w * b.sw)} × ${Math.round(rh / b.h * b.sh)}`, rx + 6 * dpr, ry - 8 * dpr > 12 * dpr ? ry - 8 * dpr : ry + 18 * dpr);
      return;
    }
    // Selected visible video clip: bounding box for moving it around.
    const c = this.transformTarget();
    if (!c) return;
    const g = this.clipBox(c);
    if (!g) return;
    o.setLineDash([6 * dpr, 4 * dpr]);
    o.strokeStyle = '#5b8cff';
    o.lineWidth = 1.5 * dpr;
    o.strokeRect(g.x, g.y, g.w, g.h);
    o.setLineDash([]);
    if (this.drag && this.drag.mode === 'move' && this.drag.snapped) {
      o.strokeStyle = 'rgba(255,204,51,0.8)';
      o.beginPath();
      if (this.drag.snapped.x) { o.moveTo(W / 2, 0); o.lineTo(W / 2, H); }
      if (this.drag.snapped.y) { o.moveTo(0, H / 2); o.lineTo(W, H / 2); }
      o.stroke();
    }
  }

  cropHandles(x, y, w, h) {
    return [[x, y], [x + w / 2, y], [x + w, y], [x + w, y + h / 2], [x + w, y + h], [x + w / 2, y + h], [x, y + h], [x, y + h / 2]];
  }

  transformTarget() {
    const [c] = selectedClips('video');
    if (!c || state.tracks.video[c.track].hidden) return null;
    return clipAt('video', c.track, state.playhead) === c ? c : null;
  }

  clipBox(c) {
    const m = mediaById(c.mediaId);
    if (!m) return null;
    const g = clipGeometry(c, m.width, m.height);
    const k = this.overlay.width / state.project.width;
    return { x: g.dx * k, y: g.dy * k, w: g.dw * k, h: g.dh * k, k };
  }

  // ---------- overlay interaction ----------
  pos(e) {
    const r = this.overlay.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    return { x: (e.clientX - r.left) * dpr, y: (e.clientY - r.top) * dpr };
  }

  onDown(e) {
    const p = this.pos(e);
    const dpr = window.devicePixelRatio || 1;
    const cc = this.cropClip();
    if (cc) {
      const b = this.sourceBox(cc), cr = cc.crop;
      const rx = b.x + cr.l * b.w, ry = b.y + cr.t * b.h, rw = b.w * (1 - cr.l - cr.r), rh = b.h * (1 - cr.t - cr.b);
      const hs = this.cropHandles(rx, ry, rw, rh);
      const names = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
      let handle = null;
      hs.forEach(([hx, hy], i) => { if (Math.abs(p.x - hx) < 10 * dpr && Math.abs(p.y - hy) < 10 * dpr) handle = names[i]; });
      if (!handle && p.x > rx && p.x < rx + rw && p.y > ry && p.y < ry + rh) handle = 'move';
      if (!handle) return;
      this.drag = { mode: 'crop', handle, clip: cc, p0: p, crop0: { ...cr }, box: b, committed: false };
      this.overlay.setPointerCapture(e.pointerId);
      return;
    }
    const c = this.transformTarget();
    if (!c) return;
    const g = this.clipBox(c);
    if (!g || p.x < g.x || p.x > g.x + g.w || p.y < g.y || p.y > g.y + g.h) return;
    this.drag = { mode: 'move', clip: c, p0: p, x0: c.x, y0: c.y, k: g.k, committed: false };
    this.overlay.setPointerCapture(e.pointerId);
  }

  onMove(e) {
    const p = this.pos(e);
    if (!this.drag) { this.updateCursor(p); return; }
    const d = this.drag;
    if (!d.committed) { commit(); d.committed = true; }
    if (d.mode === 'move') {
      let x = d.x0 + (p.x - d.p0.x) / d.k, y = d.y0 + (p.y - d.p0.y) / d.k;
      d.snapped = null;
      if (state.snap) {
        const th = 12 / d.k;
        d.snapped = { x: Math.abs(x) < th, y: Math.abs(y) < th };
        if (d.snapped.x) x = 0;
        if (d.snapped.y) y = 0;
      }
      d.clip.x = Math.round(x); d.clip.y = Math.round(y);
    } else {
      const b = d.box, c0 = d.crop0, min = 0.05;
      const dx = (p.x - d.p0.x) / b.w, dy = (p.y - d.p0.y) / b.h;
      const cr = { ...c0 };
      const h = d.handle;
      if (h === 'move') {
        const w = 1 - c0.l - c0.r, hh = 1 - c0.t - c0.b;
        cr.l = clamp(c0.l + dx, 0, 1 - w); cr.r = 1 - w - cr.l;
        cr.t = clamp(c0.t + dy, 0, 1 - hh); cr.b = 1 - hh - cr.t;
      } else {
        if (h.includes('w')) cr.l = clamp(c0.l + dx, 0, 1 - c0.r - min);
        if (h.includes('e')) cr.r = clamp(c0.r - dx, 0, 1 - c0.l - min);
        if (h.includes('n')) cr.t = clamp(c0.t + dy, 0, 1 - c0.b - min);
        if (h.includes('s')) cr.b = clamp(c0.b - dy, 0, 1 - c0.t - min);
      }
      d.clip.crop = cr;
    }
    emit('clipprops');
  }

  onUp() {
    if (this.drag) { this.drag = null; emit('clipprops'); }
  }

  updateCursor(p) {
    let cur = 'default';
    const dpr = window.devicePixelRatio || 1;
    const cc = this.cropClip();
    if (cc) {
      const b = this.sourceBox(cc), cr = cc.crop;
      const rx = b.x + cr.l * b.w, ry = b.y + cr.t * b.h, rw = b.w * (1 - cr.l - cr.r), rh = b.h * (1 - cr.t - cr.b);
      const curs = ['nwse-resize', 'ns-resize', 'nesw-resize', 'ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize', 'ew-resize'];
      this.cropHandles(rx, ry, rw, rh).forEach(([hx, hy], i) => {
        if (Math.abs(p.x - hx) < 10 * dpr && Math.abs(p.y - hy) < 10 * dpr) cur = curs[i];
      });
      if (cur === 'default' && p.x > rx && p.x < rx + rw && p.y > ry && p.y < ry + rh) cur = 'move';
    } else {
      const c = this.transformTarget();
      const g = c && this.clipBox(c);
      if (g && p.x >= g.x && p.x <= g.x + g.w && p.y >= g.y && p.y <= g.y + g.h) cur = 'move';
    }
    this.overlay.style.cursor = cur;
  }
}

export { clampScale };

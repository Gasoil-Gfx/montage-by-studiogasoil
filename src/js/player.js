import {
  state, emit, commit, clipAt, nextClipAfter, mediaById, clipGeometry, totalDuration, q, selectedClips, clampScale,
  isGraphic, clipAlpha, hasMotion, transformAt, sourceTimeAt, setTransform, xfadeTail, activeXfade, prevAdjacent,
} from './store.js';
import { drawGraphic, measureGraphicBox } from './graphics.js';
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
    this.imgEls = new Map();
    this.playing = false;
    this.drawQueued = false;
    this.drag = null;

    new ResizeObserver(() => this.layout()).observe(frameEl.parentElement);
    overlay.addEventListener('pointerdown', e => this.onDown(e));
    overlay.addEventListener('pointermove', e => this.onMove(e));
    overlay.addEventListener('pointerup', e => this.onUp(e));
    overlay.addEventListener('pointercancel', e => this.onUp(e));
    overlay.addEventListener('dblclick', e => this.onDbl(e));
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
  key(c, suffix = '') { return `${c.type}${c.track}:${c.mediaId}${suffix}`; }

  imgFor(m) {
    if (!m || m.missing) return null;
    let img = this.imgEls.get(m.id);
    if (!img) {
      img = new Image();
      img.onload = () => this.requestDraw();
      img.src = m.url;
      this.imgEls.set(m.id, img);
    }
    return img;
  }

  elFor(c, suffix = '') {
    if (isGraphic(c)) return null;
    const m = mediaById(c.mediaId);
    if (!m || m.missing || m.isImage) return null;
    const src = m.previewUrl || m.url;
    const k = this.key(c, suffix);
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
    if (m.previewUrl || m.proxying || m.isImage) return;
    m.proxying = true;
    setStatus(`Preparing preview for “${m.name}”…`);
    try {
      m.previewUrl = await window.api.proxy(m.path, m.hasVideo);
      for (const e of this.els.values()) if (e.dataset.src === m.url) { e.dataset.src = m.previewUrl; e.src = m.previewUrl; }
      this.refresh();
    } catch {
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
    for (const id of [...this.imgEls.keys()]) {
      if (!mediaById(id)) this.imgEls.delete(id);
    }
  }

  /** Element suffix for the outgoing clip of a crossfade: its own element unless it shares media with the incoming one. */
  tailSuffix(x) { return x.clip.mediaId === x.incoming.mediaId ? ':xf' : ''; }

  driveEl(e, target) {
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

  // ---------- sync & playback ----------
  sync(t) {
    const active = new Set();
    for (const type of ['video', 'audio']) {
      state.tracks[type].forEach((tr, idx) => {
        if (type === 'video' && tr.hidden) return;
        const c = clipAt(type, idx, t);
        if (c && !isGraphic(c)) {
          const e = this.elFor(c);
          if (e) {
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
        }
        // Crossfade: keep the outgoing clip running underneath the incoming one.
        if (type === 'video') {
          const x = xfadeTail(idx, t);
          if (x) {
            const xe = this.elFor(x.clip, this.tailSuffix(x));
            if (xe) { active.add(xe); this.driveEl(xe, x.srcT); }
          }
        }
        // Pre-roll the next clip so cuts are smooth.
        const n = nextClipAfter(type, idx, t);
        if (n && !isGraphic(n) && n.start - t < 1.0) {
          const ne = this.elFor(n);
          if (ne && !active.has(ne) && ne.paused && Math.abs(ne.currentTime - n.in) > 0.05) ne.currentTime = n.in;
          // A same-media crossfade needs a second element parked where the outgoing clip ends.
          if (type === 'video' && activeXfade(n) > 0) {
            const a = prevAdjacent(n);
            if (a && a.mediaId === n.mediaId) {
              const xe = this.elFor(a, ':xf');
              if (xe && !active.has(xe) && xe.paused && Math.abs(xe.currentTime - a.out) > 0.05) xe.currentTime = a.out;
            }
          }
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
    return c && !isGraphic(c) ? c : null;
  }

  draw() {
    const ctx = this.ctx, W = this.canvas.width, H = this.canvas.height;
    const cc = this.cropClip();
    if (cc) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      this.drawCropSource(cc);
    } else {
      this.composite(ctx, W, H);
    }
    this.drawOverlay();
  }

  /** Draw the composited program frame at the playhead into any W×H context (preview or offscreen snapshot). */
  composite(ctx, W, H) {
    const k = W / state.project.width;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    state.tracks.video.forEach((tr, idx) => {
      if (tr.hidden) return;
      const c = clipAt('video', idx, state.playhead);
      if (!c) return;
      const x = xfadeTail(idx, state.playhead);
      if (x) {
        const xe = this.els.get(this.key(x.clip, this.tailSuffix(x)));
        if (xe && xe.readyState >= 2 && xe.videoWidth) {
          const g = clipGeometry(x.clip, xe.videoWidth, xe.videoHeight, x.clip.start + (x.srcT - x.clip.in));
          ctx.save();
          ctx.globalAlpha = x.clip.opacity !== undefined ? x.clip.opacity : 1;
          ctx.drawImage(xe, g.sx, g.sy, g.sw, g.sh, g.dx * k, g.dy * k, g.dw * k, g.dh * k);
          ctx.restore();
        }
      }
      const alpha = clipAlpha(c, state.playhead);
      if (alpha <= 0.001) return;
      ctx.save();
      ctx.globalAlpha = alpha;
      if (isGraphic(c)) {
        drawGraphic(ctx, c, state.project.width, state.project.height, k);
      } else {
        const m = mediaById(c.mediaId);
        if (m && m.isImage) {
          const img = this.imgFor(m);
          if (img && img.complete && img.naturalWidth) {
            const g = clipGeometry(c, img.naturalWidth, img.naturalHeight);
            ctx.drawImage(img, g.sx, g.sy, g.sw, g.sh, g.dx * k, g.dy * k, g.dw * k, g.dh * k);
          }
        } else {
          const e = this.els.get(this.key(c));
          if (e && e.readyState >= 2 && e.videoWidth) {
            const g = clipGeometry(c, e.videoWidth, e.videoHeight);
            ctx.drawImage(e, g.sx, g.sy, g.sw, g.sh, g.dx * k, g.dy * k, g.dw * k, g.dh * k);
          }
        }
      }
      ctx.restore();
    });
  }

  /**
   * Resolve once every visible layer at the playhead has a decoded frame (or the timeout passes).
   * Returns the names of layers that still were not ready.
   */
  async waitForFrame(timeoutMs = 8000) {
    const deadline = performance.now() + timeoutMs;
    const t = state.playhead;
    for (;;) {
      this.sync(t);
      const notReady = [];
      state.tracks.video.forEach((tr, idx) => {
        if (tr.hidden) return;
        const c = clipAt('video', idx, t);
        if (!c || isGraphic(c)) return;
        const x = xfadeTail(idx, t);
        if (x) {
          const xe = this.els.get(this.key(x.clip, this.tailSuffix(x)));
          if (!xe || xe.seeking || xe.readyState < 2 || !xe.videoWidth ||
              Math.abs(xe.currentTime - x.srcT) > 0.5 / state.project.fps + 1e-3) notReady.push('crossfade');
        }
        const m = mediaById(c.mediaId);
        if (!m || m.missing) { notReady.push(`${m ? m.name : 'media'} (missing)`); return; }
        if (m.isImage) {
          const img = this.imgFor(m);
          if (!img || !img.complete || !img.naturalWidth) notReady.push(m.name);
          return;
        }
        const e = this.els.get(this.key(c));
        const target = c.in + (t - c.start);
        if (!e || m.proxying || e.seeking || e.readyState < 2 || !e.videoWidth ||
            Math.abs(e.currentTime - target) > 0.5 / state.project.fps + 1e-3) notReady.push(m.name);
      });
      if (!notReady.length || performance.now() > deadline) return notReady;
      await new Promise(r => setTimeout(r, 40));
    }
  }

  /** Source frame layout while editing a crop: the whole uncropped frame, fitted. */
  sourceBox(c) {
    const m = mediaById(c.mediaId);
    const e = m && m.isImage ? this.imgFor(m) : this.els.get(this.key(c));
    const sw = (e && (e.videoWidth || e.naturalWidth)) || m.width;
    const sh = (e && (e.videoHeight || e.naturalHeight)) || m.height;
    const W = this.overlay.width, H = this.overlay.height;
    const s = Math.min(W / sw, H / sh) * 0.92;
    const w = sw * s, h = sh * s;
    return { x: (W - w) / 2, y: (H - h) / 2, w, h, sw, sh, e };
  }

  drawCropSource(c) {
    const m = mediaById(c.mediaId);
    if (!m) return;
    if (m.isImage) {
      const img = this.imgFor(m);
      if (!img || !img.complete || !img.naturalWidth) return;
      const b = this.sourceBox(c);
      const r = this.canvas.width / this.overlay.width;
      this.ctx.drawImage(img, b.x * r, b.y * r, b.w * r, b.h * r);
      return;
    }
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
      o.strokeStyle = '#ffd400';
      o.lineWidth = 2 * dpr;
      o.strokeRect(rx, ry, rw, rh);
      o.strokeStyle = 'rgba(255,212,0,0.35)';
      o.lineWidth = 1 * dpr;
      o.beginPath();
      for (let i = 1; i < 3; i++) {
        o.moveTo(rx + rw * i / 3, ry); o.lineTo(rx + rw * i / 3, ry + rh);
        o.moveTo(rx, ry + rh * i / 3); o.lineTo(rx + rw, ry + rh * i / 3);
      }
      o.stroke();
      o.fillStyle = '#ffd400';
      for (const [hx, hy] of this.boxHandles(rx, ry, rw, rh)) o.fillRect(hx - 5 * dpr, hy - 5 * dpr, 10 * dpr, 10 * dpr);
      o.font = `${12 * dpr}px system-ui, sans-serif`;
      o.fillStyle = '#ffd400';
      o.fillText(`Crop ${Math.round(rw / b.w * b.sw)} × ${Math.round(rh / b.h * b.sh)}`, rx + 6 * dpr, ry - 8 * dpr > 12 * dpr ? ry - 8 * dpr : ry + 18 * dpr);
      return;
    }

    const c = this.transformTarget();
    if (!c) return;
    const g = this.clipBox(c);
    if (!g) return;
    o.setLineDash([6 * dpr, 4 * dpr]);
    o.strokeStyle = '#b6f53c';
    o.lineWidth = 1.5 * dpr;
    o.strokeRect(g.x, g.y, g.w, g.h);
    o.setLineDash([]);

    if (c.kind === 'shape') {
      o.fillStyle = '#b6f53c';
      for (const [hx, hy] of this.boxHandles(g.x, g.y, g.w, g.h)) {
        o.fillRect(hx - 4 * dpr, hy - 4 * dpr, 8 * dpr, 8 * dpr);
      }
    } else if (c.kind === 'text') {
      o.fillStyle = '#b6f53c';
      for (const [hx, hy] of this.cornerHandles(g.x, g.y, g.w, g.h)) {
        o.fillRect(hx - 4 * dpr, hy - 4 * dpr, 8 * dpr, 8 * dpr);
      }
    }

    if (this.drag && this.drag.mode === 'move' && this.drag.snapped) {
      o.strokeStyle = 'rgba(255,212,0,0.85)';
      o.lineWidth = 1 * dpr;
      o.beginPath();
      if (this.drag.snapped.x) { o.moveTo(W / 2, 0); o.lineTo(W / 2, H); }
      if (this.drag.snapped.y) { o.moveTo(0, H / 2); o.lineTo(W, H / 2); }
      o.stroke();
    }
  }

  boxHandles(x, y, w, h) {
    return [[x, y], [x + w / 2, y], [x + w, y], [x + w, y + h / 2], [x + w, y + h], [x + w / 2, y + h], [x, y + h], [x, y + h / 2]];
  }
  cornerHandles(x, y, w, h) {
    return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  }

  transformTarget() {
    const [c] = selectedClips('video');
    if (!c || state.tracks.video[c.track].hidden) return null;
    return clipAt('video', c.track, state.playhead) === c ? c : null;
  }

  clipBox(c) {
    const P = state.project;
    const k = this.overlay.width / P.width;
    if (isGraphic(c)) {
      const m = measureGraphicBox(this.ctx, c, P.width, P.height);
      return { x: (m.cx - m.w / 2) * k, y: (m.cy - m.h / 2) * k, w: m.w * k, h: m.h * k, cx: m.cx * k, cy: m.cy * k, k };
    }
    const m = mediaById(c.mediaId);
    if (!m) return null;
    const g = clipGeometry(c, m.width, m.height);
    return { x: g.dx * k, y: g.dy * k, w: g.dw * k, h: g.dh * k, k };
  }

  // ---------- overlay interaction ----------
  pos(e) {
    const r = this.overlay.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    return { x: (e.clientX - r.left) * dpr, y: (e.clientY - r.top) * dpr };
  }

  hitBoxHandle(p, g, kind) {
    const dpr = window.devicePixelRatio || 1;
    if (kind === 'shape') {
      const names = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
      const hs = this.boxHandles(g.x, g.y, g.w, g.h);
      for (let i = 0; i < hs.length; i++) {
        if (Math.abs(p.x - hs[i][0]) < 9 * dpr && Math.abs(p.y - hs[i][1]) < 9 * dpr) return names[i];
      }
    } else if (kind === 'text') {
      const names = ['nw', 'ne', 'se', 'sw'];
      const hs = this.cornerHandles(g.x, g.y, g.w, g.h);
      for (let i = 0; i < hs.length; i++) {
        if (Math.abs(p.x - hs[i][0]) < 9 * dpr && Math.abs(p.y - hs[i][1]) < 9 * dpr) return names[i];
      }
    }
    return null;
  }

  onDown(e) {
    const p = this.pos(e);
    const dpr = window.devicePixelRatio || 1;
    const cc = this.cropClip();
    if (cc) {
      const b = this.sourceBox(cc), cr = cc.crop;
      const rx = b.x + cr.l * b.w, ry = b.y + cr.t * b.h, rw = b.w * (1 - cr.l - cr.r), rh = b.h * (1 - cr.t - cr.b);
      const hs = this.boxHandles(rx, ry, rw, rh);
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
    if (!g) return;

    const handle = this.hitBoxHandle(p, g, c.kind);
    if (handle && c.kind === 'shape') {
      this.drag = { mode: 'resize-shape', handle, clip: c, p0: p, x0: c.x, y0: c.y, w0: c.w, h0: c.h, k: g.k, committed: false };
      this.overlay.setPointerCapture(e.pointerId);
      return;
    }
    if (handle && c.kind === 'text') {
      const dist0 = Math.max(10, Math.hypot(p.x - g.cx, p.y - g.cy));
      this.drag = { mode: 'scale-text', handle, clip: c, cx: g.cx, cy: g.cy, dist0, size0: c.size, committed: false };
      this.overlay.setPointerCapture(e.pointerId);
      return;
    }

    if (p.x < g.x || p.x > g.x + g.w || p.y < g.y || p.y > g.y + g.h) return;
    const tr = !isGraphic(c) && hasMotion(c) ? transformAt(c, sourceTimeAt(c)) : c;
    this.drag = { mode: 'move', clip: c, p0: p, x0: tr.x, y0: tr.y, k: g.k, committed: false };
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
      if (isGraphic(d.clip)) { d.clip.x = Math.round(x); d.clip.y = Math.round(y); }
      else setTransform(d.clip, { x: Math.round(x), y: Math.round(y) }); // keys the animation if the clip has one
    } else if (d.mode === 'resize-shape') {
      const dx = (p.x - d.p0.x) / d.k, dy = (p.y - d.p0.y) / d.k;
      const h = d.handle;
      const keepRatio = e.shiftKey || !!d.clip.lockRatio;
      const ratio = d.w0 / Math.max(1, d.h0);
      let w = d.w0, hh = d.h0, x = d.x0, y = d.y0;
      if (keepRatio) {
        const hasX = h.includes('e') || h.includes('w');
        const hasY = h.includes('n') || h.includes('s');
        if (hasX && hasY) {
          const wCand = Math.max(16, h.includes('e') ? d.w0 + dx : d.w0 - dx);
          const hCand = Math.max(8, h.includes('s') ? d.h0 + dy : d.h0 - dy);
          if (Math.abs(wCand / d.w0 - 1) >= Math.abs(hCand / d.h0 - 1)) {
            w = wCand; hh = Math.max(8, w / ratio);
          } else {
            hh = hCand; w = Math.max(16, hh * ratio);
          }
          x = h.includes('e') ? d.x0 + (w - d.w0) / 2 : d.x0 - (w - d.w0) / 2;
          y = h.includes('s') ? d.y0 + (hh - d.h0) / 2 : d.y0 - (hh - d.h0) / 2;
        } else if (hasX) {
          w = Math.max(16, h.includes('e') ? d.w0 + dx : d.w0 - dx);
          hh = Math.max(8, w / ratio);
          x = h.includes('e') ? d.x0 + (w - d.w0) / 2 : d.x0 - (w - d.w0) / 2;
        } else if (hasY) {
          hh = Math.max(8, h.includes('s') ? d.h0 + dy : d.h0 - dy);
          w = Math.max(16, hh * ratio);
          y = h.includes('s') ? d.y0 + (hh - d.h0) / 2 : d.y0 - (hh - d.h0) / 2;
        }
      } else {
        if (h.includes('e')) { w = Math.max(16, d.w0 + dx); x = d.x0 + (w - d.w0) / 2; }
        if (h.includes('w')) { w = Math.max(16, d.w0 - dx); x = d.x0 - (w - d.w0) / 2; }
        if (h.includes('s')) { hh = Math.max(8, d.h0 + dy); y = d.y0 + (hh - d.h0) / 2; }
        if (h.includes('n')) { hh = Math.max(8, d.h0 - dy); y = d.y0 - (hh - d.h0) / 2; }
      }
      d.clip.w = Math.round(w); d.clip.h = Math.round(hh);
      d.clip.x = Math.round(x); d.clip.y = Math.round(y);
    } else if (d.mode === 'scale-text') {
      const dist = Math.max(10, Math.hypot(p.x - d.cx, p.y - d.cy));
      d.clip.size = Math.round(clamp(d.size0 * (dist / d.dist0), 16, 300));
    } else {
      const b = d.box, c0 = d.crop0, min = 0.05;
      const dx = (p.x - d.p0.x) / b.w, dy = (p.y - d.p0.y) / b.h;
      const cr = { ...c0 };
      const h = d.handle;
      if (h === 'move') {
        const w = 1 - c0.l - c0.r, hh = 1 - c0.t - c0.b;
        cr.l = clamp(c0.l + dx, 0, 1 - w); cr.r = 1 - w - cr.l;
        cr.t = clamp(c0.t + dy, 0, 1 - hh); cr.b = 1 - hh - cr.t;
      } else if (e.shiftKey && h.length === 2) {
        const w0 = 1 - c0.l - c0.r, h0 = 1 - c0.t - c0.b;
        const maxW = h.includes('w') ? 1 - c0.r : 1 - c0.l;
        const maxH = h.includes('n') ? 1 - c0.b : 1 - c0.t;
        const wCand = clamp(h.includes('w') ? w0 - dx : w0 + dx, min, maxW);
        const hCand = clamp(h.includes('n') ? h0 - dy : h0 + dy, min, maxH);
        const scale = Math.abs(wCand / w0 - 1) >= Math.abs(hCand / h0 - 1) ? wCand / w0 : hCand / h0;
        const maxScale = Math.min(maxW / w0, maxH / h0);
        const minScale = Math.max(min / w0, min / h0);
        const s = clamp(scale, minScale, maxScale);
        const nw = w0 * s, nh = h0 * s;
        if (h.includes('w')) cr.l = 1 - c0.r - nw; else cr.r = 1 - c0.l - nw;
        if (h.includes('n')) cr.t = 1 - c0.b - nh; else cr.b = 1 - c0.t - nh;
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

  onDbl() {
    const c = this.transformTarget();
    if (c && c.kind === 'text') {
      const ta = document.getElementById('insp-text-input');
      if (ta) { ta.focus(); ta.select(); }
    }
  }

  updateCursor(p) {
    let cur = 'default';
    const dpr = window.devicePixelRatio || 1;
    const cc = this.cropClip();
    if (cc) {
      const b = this.sourceBox(cc), cr = cc.crop;
      const rx = b.x + cr.l * b.w, ry = b.y + cr.t * b.h, rw = b.w * (1 - cr.l - cr.r), rh = b.h * (1 - cr.t - cr.b);
      const curs = ['nwse-resize', 'ns-resize', 'nesw-resize', 'ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize', 'ew-resize'];
      this.boxHandles(rx, ry, rw, rh).forEach(([hx, hy], i) => {
        if (Math.abs(p.x - hx) < 10 * dpr && Math.abs(p.y - hy) < 10 * dpr) cur = curs[i];
      });
      if (cur === 'default' && p.x > rx && p.x < rx + rw && p.y > ry && p.y < ry + rh) cur = 'move';
    } else {
      const c = this.transformTarget();
      const g = c && this.clipBox(c);
      if (g) {
        const handle = this.hitBoxHandle(p, g, c.kind);
        if (handle) {
          const map = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize' };
          cur = map[handle] || 'nwse-resize';
        } else if (p.x >= g.x && p.x <= g.x + g.w && p.y >= g.y && p.y <= g.y + g.h) {
          cur = 'move';
        }
      }
    }
    this.overlay.style.cursor = cur;
  }
}

export { clampScale };

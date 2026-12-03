import {
  state, emit, commit, selectedClips, mediaById, clipDur, clipEnd, linkedOf, unlink, relinkSelection, clampScale,
  isGraphic, hasMotion, transformAt, sourceTimeAt, setTransform, upsertKey, EASINGS, prevAdjacent, XFADE_MAX,
} from './store.js';
import {
  TEXT_FONTS, TEXT_STYLES, SHAPE_PRESETS, COLOR_SWATCHES, shapePresetById, getRecentColors, addRecentColor,
} from './graphics.js';
import { el, fmtTC, clamp } from './util.js';

const RES_PRESETS = [
  ['3840x2160', '4K UHD · 3840×2160'],
  ['2560x1440', '1440p · 2560×1440'],
  ['1920x1080', '1080p · 1920×1080'],
  ['1280x720', '720p · 1280×720'],
  ['1080x1920', 'Vertical · 1080×1920'],
  ['1080x1350', 'Portrait 4:5 · 1080×1350'],
  ['1080x1080', 'Square · 1080×1080'],
];
const FPS_PRESETS = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60];

export class Inspector {
  constructor(root) {
    this.root = root;
    this.editing = false;
  }

  /** Re-render unless the user is typing/dragging in one of our inputs. */
  update(force = false) {
    const ae = document.activeElement;
    if (!force && ae && this.root.contains(ae) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(ae.tagName)) {
      this.refreshValues();
      return;
    }
    this.render();
  }

  render() {
    const R = this.root;
    R.innerHTML = '';
    const v = selectedClips('video');
    const a = selectedClips('audio');
    if (!v.length && !a.length) { R.append(this.projectPanel()); return; }
    if (v.length + a.length > 2 || v.length > 1 || a.length > 1) {
      R.append(el('div', { class: 'insp-section' },
        el('h3', {}, `${v.length + a.length} clips selected`),
        el('p', { class: 'muted small' }, 'Select a single clip to edit its properties. You can still move, split or delete them together.')));
    }
    if (v.length === 1) {
      if (v[0].kind === 'text') R.append(this.textPanel(v[0]));
      else if (v[0].kind === 'shape') R.append(this.shapePanel(v[0]));
      else R.append(this.videoPanel(v[0]));
    }
    if (a.length === 1) R.append(this.audioPanel(a[0]));
    if (v.length === 1 && !isGraphic(v[0]) && a.length === 1 && (!v[0].linkId || v[0].linkId !== a[0].linkId)) {
      R.append(el('div', { class: 'insp-section' },
        el('button', { class: 'wide', onclick: () => { if (relinkSelection()) emit('clips'); } }, 'Link video + audio')));
    }
  }

  // live-edit helper: one undo step per gesture
  live(apply) {
    return ev => {
      if (!this.editing) { commit(); this.editing = true; }
      apply(ev);
      emit('clipprops');
    };
  }
  done() { this.editing = false; }

  slider({ label, min, max, step, value, unit = '', fmt = v => v, parse = v => v, onChange }) {
    const num = el('input', { type: 'number', min: fmt(min), max: fmt(max), step: 'any', value: round2(fmt(value)) });
    const rng = el('input', { type: 'range', min, max, step, value });
    const inRng = this.live(() => { onChange(+rng.value); num.value = round2(fmt(+rng.value)); });
    const inNum = this.live(() => {
      if (num.value === '' || isNaN(+num.value)) return;
      const v = clamp(parse(+num.value), min, max);
      rng.value = v; onChange(v);
    });
    rng.addEventListener('input', inRng);
    rng.addEventListener('change', () => this.done());
    num.addEventListener('input', inNum);
    num.addEventListener('change', () => { this.done(); this.render(); });
    return el('div', { class: 'field' }, el('label', {}, label),
      el('div', { class: 'slider-row' }, rng, el('div', { class: 'num' }, num, unit ? el('span', { class: 'unit' }, unit) : null)));
  }

  numberField(label, value, unit, onChange, { min = -Infinity, max = Infinity } = {}) {
    const num = el('input', { type: 'number', value: round2(value), step: 'any' });
    num.addEventListener('input', this.live(() => {
      if (num.value === '' || isNaN(+num.value)) return;
      onChange(clamp(+num.value, min, max));
    }));
    num.addEventListener('change', () => { this.done(); this.render(); });
    return el('div', { class: 'mini-field' }, el('label', {}, label), el('div', { class: 'num' }, num, el('span', { class: 'unit' }, unit)));
  }

  colorField(label, value, onChange) {
    const cur = (value || '#f4f5f7').toLowerCase();
    const picker = el('input', { type: 'color', value: cur, class: 'color-input' });
    const hex = el('span', { class: 'mono small muted' }, cur.toUpperCase());
    picker.addEventListener('input', this.live(() => {
      onChange(picker.value);
      hex.textContent = picker.value.toUpperCase();
    }));
    picker.addEventListener('change', () => {
      addRecentColor(picker.value);
      this.done();
      this.render();
    });
    const pickSwatch = col => {
      commit();
      addRecentColor(col);
      onChange(col);
      emit('clipprops');
      this.render();
    };
    const row = el('div', { class: 'color-row' }, picker, hex);
    const presets = el('div', { class: 'swatches' }, COLOR_SWATCHES.map(col => el('button', {
      class: 'swatch' + (col.toLowerCase() === cur ? ' active' : ''),
      style: `background:${col}`,
      title: col.toUpperCase(),
      onclick: () => pickSwatch(col),
    })));
    const rec = getRecentColors();
    const recentBlock = rec.length
      ? el('div', { class: 'recent-colors' },
        el('span', { class: 'recent-label' }, 'Recent'),
        el('div', { class: 'swatches recent' }, rec.map(col => el('button', {
          class: 'swatch' + (col.toLowerCase() === cur ? ' active' : ''),
          style: `background:${col}`,
          title: `Recent: ${col.toUpperCase()}`,
          onclick: () => pickSwatch(col),
        }))))
      : null;
    return el('div', { class: 'field' }, el('label', {}, label), row, presets, recentBlock);
  }

  toggleRow(label, checked, onChange) {
    const chk = el('input', { type: 'checkbox', checked });
    chk.addEventListener('change', () => {
      commit();
      onChange(chk.checked);
      emit('clipprops');
      this.render();
    });
    return el('label', { class: 'toggle-row' }, el('span', {}, label), chk, el('span', { class: 'switch' }));
  }

  motionSection(sec, c) {
    sec.append(el('h4', {}, 'Zoom animation'));
    const fps = state.project.fps;
    const inClip = state.playhead >= c.start - 1e-6 && state.playhead <= clipEnd(c) + 1e-6;
    const addKey = () => {
      if (!inClip) return;
      commit();
      const t = sourceTimeAt(c);
      upsertKey(c, t, transformAt(c, t));
      emit('clipprops'); this.render();
    };
    if (!hasMotion(c)) {
      sec.append(el('p', { class: 'muted small' },
        'Add a keyframe, move the playhead, then change Scale or drag the picture: a second keyframe is set and Montage eases between them.'));
      sec.append(el('button', { class: 'wide', disabled: !inClip, onclick: addKey, title: inClip ? '' : 'Put the playhead over this clip' }, 'Add keyframe at playhead'));
      return;
    }
    const list = el('div', { class: 'motion-keys' });
    const here = sourceTimeAt(c);
    for (const k of c.motion) {
      const at = c.start + (k.t - c.in);
      const on = Math.abs(k.t - here) <= 0.5 / fps;
      list.append(el('div', { class: 'export-row' + (on ? ' active' : ''), style: 'cursor:pointer', title: 'Go to this keyframe',
        onclick: e => { if (e.target.closest('button')) return; state.playhead = Math.max(0, at); emit('seek'); this.render(); } },
        el('span', { class: 'k mono' }, (on ? '◆ ' : '◇ ') + fmtTC(Math.max(0, at), fps)),
        el('span', { class: 'v mono' }, `${Math.round(k.scale * 100)}%  ${k.x}, ${k.y}`),
        el('button', { class: 'icon ghost', title: 'Delete keyframe', html: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
          onclick: () => {
            commit();
            const rest = c.motion.filter(x => x !== k);
            if (rest.length) c.motion = rest;
            else { Object.assign(c, { scale: k.scale, x: k.x, y: k.y }); delete c.motion; }
            emit('clipprops'); this.render();
          } })));
    }
    sec.append(list);
    const easeNames = { 'ease-in-out': 'Smooth (ease in & out)', linear: 'Linear', 'ease-in': 'Ease in', 'ease-out': 'Ease out' };
    const easeSel = el('select', {}, EASINGS.map(e => el('option', { value: e }, easeNames[e])));
    easeSel.value = c.motion[0].ease || 'ease-in-out';
    easeSel.addEventListener('change', () => { commit(); c.motion = c.motion.map(k => ({ ...k, ease: easeSel.value })); emit('clipprops'); });
    sec.append(el('div', { class: 'field' }, el('label', {}, 'Easing'), easeSel));
    sec.append(el('div', { class: 'btn-row' },
      el('button', { disabled: !inClip, onclick: addKey }, 'Keyframe here'),
      el('button', {
        onclick: () => {
          commit();
          const tr = transformAt(c, sourceTimeAt(c));
          delete c.motion;
          Object.assign(c, { scale: tr.scale, x: Math.round(tr.x), y: Math.round(tr.y) });
          emit('clipprops'); this.render();
        },
      }, 'Remove animation')));
  }

  /** Crossfade from the clip that ends right where this one starts on the same track. */
  transitionSection(sec, c) {
    sec.append(el('h4', {}, 'Transition'));
    const prev = prevAdjacent(c);
    if (!prev) {
      sec.append(el('p', { class: 'muted small' }, 'Butt this clip against another one on the same track to crossfade between them.'));
      return;
    }
    const max = Math.max(0.1, Math.min(XFADE_MAX, clipDur(c)));
    const cur = Math.min(c.xfade || 0, max);
    const set = v => { commit(); c.xfade = v; if (!v) delete c.xfade; emit('clipprops'); this.render(); };
    sec.append(el('div', { class: 'chips' }, [['None', 0], ['Crossfade 0.5s', 0.5], ['Crossfade 1s', 1]].map(([name, v]) => el('button', {
      class: 'chip' + (Math.abs(cur - v) < 0.01 ? ' primary' : ''),
      title: v ? `Blend in from the previous clip over ${v} s` : 'Hard cut',
      onclick: () => set(Math.min(v, max)),
    }, name))));
    sec.append(this.slider({
      label: 'Crossfade length', min: 0, max, step: 0.05, value: cur, unit: 's',
      onChange: v => { c.xfade = v; if (!v) delete c.xfade; },
    }));
  }

  fadeSection(sec, c) {
    sec.append(el('h4', {}, 'Opacity & fades'));
    sec.append(this.slider({
      label: 'Opacity', min: 0, max: 1, step: 0.01, value: c.opacity !== undefined ? c.opacity : 1, unit: '%',
      fmt: v => v * 100, parse: v => v / 100, onChange: v => { c.opacity = v; },
    }));
    const dur = clipDur(c);
    const maxFade = Math.max(0.1, Math.min(10, dur));
    sec.append(this.slider({
      label: 'Fade in', min: 0, max: maxFade, step: 0.05, value: c.fadeIn || 0, unit: 's',
      onChange: v => { c.fadeIn = Math.min(v, Math.max(0, clipDur(c) - (c.fadeOut || 0))); },
    }));
    sec.append(this.slider({
      label: 'Fade out', min: 0, max: maxFade, step: 0.05, value: c.fadeOut || 0, unit: 's',
      onChange: v => { c.fadeOut = Math.min(v, Math.max(0, clipDur(c) - (c.fadeIn || 0))); },
    }));
  }

  header(c, kind, customName, badgeClass) {
    const m = mediaById(c.mediaId);
    const title = customName || (m ? m.name : 'Missing media');
    const times = [
      el('div', {}, el('span', { class: 'muted' }, 'Start'), el('span', { class: 'mono' }, fmtTC(c.start, state.project.fps))),
      el('div', {}, el('span', { class: 'muted' }, 'Length'), el('span', { class: 'mono' }, fmtTC(clipDur(c), state.project.fps))),
    ];
    if (!isGraphic(c) && !(m && m.isImage)) {
      times.push(el('div', {}, el('span', { class: 'muted' }, 'Source in'), el('span', { class: 'mono' }, fmtTC(c.in, state.project.fps))));
    } else {
      times.push(el('div', {}, el('span', { class: 'muted' }, 'End'), el('span', { class: 'mono' }, fmtTC(clipEnd(c), state.project.fps))));
    }
    return [
      el('div', { class: 'insp-title' },
        el('span', { class: `badge ${badgeClass || c.type}` }, kind + (c.track + 1)),
        el('span', { class: 'insp-name', title: m ? m.path : title }, title)),
      el('div', { class: 'insp-times' }, ...times),
    ];
  }

  videoPanel(c) {
    const m = mediaById(c.mediaId);
    const sec = el('div', { class: 'insp-section' }, ...this.header(c, 'V'));

    this.transitionSection(sec, c);

    // ---- crop
    const cropOn = state.cropMode;
    sec.append(el('h4', {}, 'Crop'));
    sec.append(el('button', {
      class: 'wide' + (cropOn ? ' primary' : ''),
      onclick: () => { state.cropMode = !state.cropMode; emit('cropmode'); this.render(); },
    }, cropOn ? 'Done cropping' : 'Edit crop on preview'));
    const aspects = [['Free', null], ['16:9', 16 / 9], ['9:16', 9 / 16], ['1:1', 1], ['4:3', 4 / 3], ['4:5', 4 / 5]];
    sec.append(el('div', { class: 'chips' }, aspects.map(([name, r]) => el('button', {
      class: 'chip',
      title: r ? `Largest centered ${name} crop` : 'Remove crop',
      onclick: () => {
        commit();
        if (!r) c.crop = { l: 0, t: 0, r: 0, b: 0 };
        else {
          const srcR = m.width / m.height;
          if (srcR > r) { const w = r / srcR; c.crop = { l: (1 - w) / 2, r: (1 - w) / 2, t: 0, b: 0 }; }
          else { const h = srcR / r; c.crop = { l: 0, r: 0, t: (1 - h) / 2, b: (1 - h) / 2 }; }
        }
        emit('clipprops'); this.render();
      },
    }, name))));
    const cropField = (label, key) => this.numberField(label, c.crop[key] * 100, '%', v => {
      const other = { l: 'r', r: 'l', t: 'b', b: 't' }[key];
      c.crop = { ...c.crop, [key]: clamp(v / 100, 0, 0.95 - c.crop[other]) };
    }, { min: 0, max: 95 });
    sec.append(el('div', { class: 'grid4' }, cropField('Left', 'l'), cropField('Top', 't'), cropField('Right', 'r'), cropField('Bottom', 'b')));

    // ---- transform
    sec.append(el('h4', {}, 'Position & size'));
    // With a zoom animation these show the animated values at the playhead, and edits set a keyframe there.
    const tr = transformAt(c, sourceTimeAt(c));
    sec.append(this.slider({
      label: 'Scale', min: 0.1, max: 4, step: 0.01, value: tr.scale, unit: '%',
      fmt: v => v * 100, parse: v => v / 100, onChange: v => { setTransform(c, { scale: clampScale(v) }); },
    }));
    sec.append(el('div', { class: 'grid2' },
      this.numberField('X', Math.round(tr.x), 'px', v => { setTransform(c, { x: Math.round(v) }); }),
      this.numberField('Y', Math.round(tr.y), 'px', v => { setTransform(c, { y: Math.round(v) }); })));
    const P = state.project;
    const fitFill = fill => {
      const sw = m.width * (1 - c.crop.l - c.crop.r), sh = m.height * (1 - c.crop.t - c.crop.b);
      const fit = Math.min(P.width / sw, P.height / sh), fl = Math.max(P.width / sw, P.height / sh);
      commit(); setTransform(c, { scale: fill ? fl / fit : 1, x: 0, y: 0 }); emit('clipprops'); this.render();
    };
    sec.append(el('div', { class: 'btn-row' },
      el('button', { onclick: () => fitFill(false), title: 'Whole picture visible' }, 'Fit'),
      el('button', { onclick: () => fitFill(true), title: 'Fill the frame, cropping edges' }, 'Fill'),
      el('button', { onclick: () => { commit(); setTransform(c, { x: 0, y: 0 }); emit('clipprops'); this.render(); } }, 'Center')));

    this.motionSection(sec, c);
    this.fadeSection(sec, c);
    sec.append(el('p', { class: 'muted small' }, 'Tip: drag the picture in the preview to move it.'));
    sec.append(this.linkRow(c));
    return sec;
  }

  textPanel(c) {
    const sec = el('div', { class: 'insp-section' }, ...this.header(c, 'V', 'Text layer', 'text'));

    // ---- text content
    sec.append(el('h4', {}, 'Text'));
    const ta = el('textarea', { id: 'insp-text-input', class: 'insp-textarea', rows: 3, placeholder: 'Type your text…' });
    ta.value = c.text || '';
    ta.addEventListener('input', this.live(() => { c.text = ta.value; }));
    ta.addEventListener('change', () => this.done());
    ta.addEventListener('blur', () => this.done());
    sec.append(ta);

    // Visual preset text designs
    sec.append(el('h4', {}, 'Presets'));
    sec.append(el('div', { class: 'text-preset-grid' }, TEXT_STYLES.map(st => {
      const a = st.apply;
      const sampleStyle = [
        `font-family:${a.font}`,
        `font-weight:${a.weight || '700'}`,
        a.italic ? 'font-style:italic' : '',
        `color:${a.color || '#ffffff'}`,
        a.bgEnabled ? `background:${a.bgColor || '#0a0a0c'};padding:2px 8px;border-radius:${Math.min(12, Math.round((a.bgRadius || 8) * 0.5))}px` : '',
        a.strokeWidth > 0 ? `-webkit-text-stroke:${Math.min(2.2, a.strokeWidth * 0.35)}px ${a.strokeColor || '#000'};paint-order:stroke fill` : '',
      ].filter(Boolean).join(';');
      return el('button', {
        class: 'text-preset-card',
        style: `background:${(st.preview && st.preview.bg) || '#1b1d24'}`,
        title: `Apply ${st.name} text style`,
        onclick: () => {
          commit();
          Object.assign(c, a);
          if (a.color) addRecentColor(a.color);
          if (a.bgEnabled && a.bgColor) addRecentColor(a.bgColor);
          emit('clipprops');
          this.render();
        },
      },
      el('span', { class: 'text-preset-sample', style: sampleStyle }, 'Aa'),
      el('span', { class: 'text-preset-name' }, st.name));
    })));

    // ---- typography
    sec.append(el('h4', {}, 'Typography'));
    const fontSel = el('select', {}, TEXT_FONTS.map(([val, label]) => el('option', { value: val }, label)));
    fontSel.value = TEXT_FONTS.some(([v]) => v === c.font) ? c.font : TEXT_FONTS[0][0];
    fontSel.addEventListener('change', () => { commit(); c.font = fontSel.value; emit('clipprops'); });
    sec.append(el('div', { class: 'field' }, el('label', {}, 'Font'), fontSel));

    sec.append(this.slider({
      label: 'Size', min: 16, max: 300, step: 1, value: c.size || 72, unit: 'px',
      onChange: v => { c.size = Math.round(v); },
    }));

    const isBold = Number(c.weight || 700) >= 700;
    const styleRow = el('div', { class: 'style-bar' },
      el('div', { class: 'icon-seg' },
        el('button', {
          class: isBold ? 'active' : '', title: 'Bold',
          onclick: () => { commit(); c.weight = isBold ? '400' : '700'; emit('clipprops'); this.render(); },
        }, el('strong', {}, 'B')),
        el('button', {
          class: c.italic ? 'active' : '', title: 'Italic',
          onclick: () => { commit(); c.italic = !c.italic; emit('clipprops'); this.render(); },
        }, el('em', {}, 'I'))),
      el('div', { class: 'icon-seg' },
        ['left', 'center', 'right'].map(al => el('button', {
          class: (c.align || 'center') === al ? 'active' : '', title: `Align ${al}`,
          html: ALIGN_ICONS[al],
          onclick: () => { commit(); c.align = al; emit('clipprops'); this.render(); },
        }))));
    sec.append(styleRow);

    sec.append(this.colorField('Color', c.color, v => { c.color = v; }));

    // ---- outline, shadow & background
    sec.append(el('h4', {}, 'Style'));
    sec.append(this.slider({
      label: 'Outline', min: 0, max: 20, step: 1, value: c.strokeWidth || 0, unit: 'px',
      onChange: v => { c.strokeWidth = Math.round(v); },
    }));
    if ((c.strokeWidth || 0) > 0) {
      sec.append(this.colorField('Outline color', c.strokeColor || '#000000', v => { c.strokeColor = v; }));
    }
    sec.append(this.toggleRow('Drop shadow', !!c.shadow, v => { c.shadow = v; }));
    sec.append(this.toggleRow('Background box', !!c.bgEnabled, v => { c.bgEnabled = v; }));
    if (c.bgEnabled) {
      sec.append(this.colorField('Box color', c.bgColor || '#0a0a0c', v => { c.bgColor = v; }));
      sec.append(this.slider({
        label: 'Box opacity', min: 0.1, max: 1, step: 0.02, value: c.bgOpacity !== undefined ? c.bgOpacity : 0.78, unit: '%',
        fmt: v => v * 100, parse: v => v / 100, onChange: v => { c.bgOpacity = v; },
      }));
      sec.append(this.slider({
        label: 'Corner radius', min: 0, max: 60, step: 1, value: c.bgRadius ?? 12, unit: 'px',
        onChange: v => { c.bgRadius = Math.round(v); },
      }));
    }

    // ---- position & rotation
    sec.append(el('h4', {}, 'Position'));
    sec.append(el('div', { class: 'grid2' },
      this.numberField('X', c.x || 0, 'px', v => { c.x = Math.round(v); }),
      this.numberField('Y', c.y || 0, 'px', v => { c.y = Math.round(v); })));
    sec.append(this.slider({
      label: 'Rotation', min: -180, max: 180, step: 1, value: c.rotation || 0, unit: '°',
      onChange: v => { c.rotation = Math.round(v); },
    }));
    sec.append(el('div', { class: 'btn-row' },
      el('button', { onclick: () => { commit(); c.x = 0; c.y = 0; c.rotation = 0; emit('clipprops'); this.render(); } }, 'Center'),
      el('button', { onclick: () => { commit(); c.x = 0; c.y = Math.round(state.project.height * 0.36); emit('clipprops'); this.render(); } }, 'Bottom')));

    this.fadeSection(sec, c);
    sec.append(el('p', { class: 'muted small' }, 'Tip: drag text in the preview to move it, or drag corners to resize.'));
    return sec;
  }

  shapePanel(c) {
    const preset = shapePresetById(c.shape);
    const sec = el('div', { class: 'insp-section' }, ...this.header(c, 'V', preset.label, 'shape'));

    // ---- shape preset switcher
    sec.append(el('h4', {}, 'Shape'));
    sec.append(el('div', { class: 'shape-grid' }, SHAPE_PRESETS.map(p => el('button', {
      class: 'shape-opt' + (c.shape === p.id ? ' active' : ''),
      title: p.label,
      onclick: () => {
        commit();
        c.shape = p.id;
        if (p.id === 'line' && c.h > 40) c.h = 16;
        else if (p.id !== 'line' && c.h <= 24) c.h = Math.round(p.h * (state.project.height / 1080));
        emit('clipprops');
        this.render();
      },
    }, el('span', { html: p.icon }), el('span', {}, p.label)))));

    // ---- fill & border
    sec.append(el('h4', {}, 'Fill & border'));
    sec.append(this.toggleRow('Fill', c.fillEnabled !== false, v => { c.fillEnabled = v; }));
    if (c.fillEnabled !== false) {
      sec.append(this.colorField('Fill color', c.fill || '#b6f53c', v => { c.fill = v; }));
    }
    sec.append(this.slider({
      label: 'Border width', min: 0, max: 32, step: 1, value: c.strokeWidth || 0, unit: 'px',
      onChange: v => { c.strokeWidth = Math.round(v); },
    }));
    if ((c.strokeWidth || 0) > 0) {
      sec.append(this.colorField('Border color', c.strokeColor || '#f4f5f7', v => { c.strokeColor = v; }));
    }
    if (c.shape === 'rect') {
      sec.append(this.slider({
        label: 'Corner radius', min: 0, max: Math.round(Math.min(c.w || 200, c.h || 200) / 2), step: 1, value: c.radius || 0, unit: 'px',
        onChange: v => { c.radius = Math.round(v); },
      }));
    }

    // ---- size & position
    sec.append(el('h4', {}, 'Size & position'));
    const ratio = (c.w || 200) / Math.max(1, c.h || 200);
    const lockBtn = el('button', {
      class: 'icon ratio-lock' + (c.lockRatio ? ' active' : ''),
      title: c.lockRatio ? 'Aspect ratio locked (R) — click to unlock' : 'Keep aspect ratio (R or Shift+drag)',
      html: c.lockRatio
        ? '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>'
        : '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.6-1.6"/></svg>',
      onclick: () => { commit(); c.lockRatio = !c.lockRatio; emit('clipprops'); this.render(); },
    });
    sec.append(el('div', { class: 'wh-row' },
      this.numberField('W', c.w || 200, 'px', v => {
        const nw = Math.round(v);
        c.w = nw;
        if (c.lockRatio) c.h = Math.max(4, Math.round(nw / ratio));
      }, { min: 8, max: 7680 }),
      lockBtn,
      this.numberField('H', c.h || 200, 'px', v => {
        const nh = Math.round(v);
        c.h = nh;
        if (c.lockRatio) c.w = Math.max(8, Math.round(nh * ratio));
      }, { min: 4, max: 4320 })));
    sec.append(el('div', { class: 'grid2' },
      this.numberField('X', c.x || 0, 'px', v => { c.x = Math.round(v); }),
      this.numberField('Y', c.y || 0, 'px', v => { c.y = Math.round(v); })));
    sec.append(this.slider({
      label: 'Rotation', min: -180, max: 180, step: 1, value: c.rotation || 0, unit: '°',
      onChange: v => { c.rotation = Math.round(v); },
    }));
    sec.append(el('div', { class: 'btn-row' },
      el('button', { onclick: () => { commit(); c.x = 0; c.y = 0; c.rotation = 0; emit('clipprops'); this.render(); } }, 'Center'),
      el('button', { onclick: () => { commit(); c.w = state.project.width; c.h = state.project.height; c.x = 0; c.y = 0; emit('clipprops'); this.render(); } }, 'Full frame')));

    this.fadeSection(sec, c);
    sec.append(el('p', { class: 'muted small' }, 'Tip: drag edges or corners in the preview to resize the shape.'));
    return sec;
  }

  audioPanel(c) {
    const sec = el('div', { class: 'insp-section' }, ...this.header(c, 'A'));
    sec.append(el('h4', {}, 'Sound'));
    sec.append(this.slider({
      label: 'Volume', min: 0, max: 2, step: 0.01, value: c.volume, unit: '%',
      fmt: v => v * 100, parse: v => v / 100, onChange: v => { c.volume = v; },
    }));
    if (c.volume > 1) sec.append(el('p', { class: 'muted small' }, 'Boost above 100% is applied on export (preview plays at 100%).'));
    const maxFade = Math.max(0.1, Math.min(10, clipDur(c)));
    sec.append(this.slider({
      label: 'Fade in', min: 0, max: maxFade, step: 0.05, value: c.fadeIn, unit: 's',
      onChange: v => { c.fadeIn = Math.min(v, clipDur(c) - c.fadeOut); },
    }));
    sec.append(this.slider({
      label: 'Fade out', min: 0, max: maxFade, step: 0.05, value: c.fadeOut, unit: 's',
      onChange: v => { c.fadeOut = Math.min(v, clipDur(c) - c.fadeIn); },
    }));
    sec.append(this.linkRow(c));
    return sec;
  }

  linkRow(c) {
    if (!c.linkId || linkedOf(c).length < 2) return el('div');
    return el('div', { class: 'link-row' },
      el('span', { class: 'muted small link-label' },
        el('span', { html: '<svg viewBox="0 0 24 24"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>' }),
        'Linked — moves & cuts together'),
      el('button', { class: 'small', onclick: () => { unlink(c); emit('clips'); } }, 'Unlink'));
  }

  projectPanel() {
    const P = state.project;
    const resKey = `${P.width}x${P.height}`;
    const resSel = el('select', {});
    const known = RES_PRESETS.some(([k]) => k === resKey);
    if (!known) resSel.append(el('option', { value: resKey }, `Custom · ${P.width}×${P.height}`));
    for (const [k, label] of RES_PRESETS) resSel.append(el('option', { value: k }, label));
    resSel.value = resKey;
    resSel.addEventListener('change', () => {
      const [w, h] = resSel.value.split('x').map(Number);
      commit(); P.width = w; P.height = h; P.userSet = true; emit('project');
    });
    const fpsSel = el('select', {});
    const fpsList = FPS_PRESETS.includes(P.fps) ? FPS_PRESETS : [P.fps, ...FPS_PRESETS];
    for (const f of fpsList) fpsSel.append(el('option', { value: f }, `${f} fps`));
    fpsSel.value = String(P.fps);
    fpsSel.addEventListener('change', () => { commit(); P.fps = +fpsSel.value; P.userSet = true; emit('project'); });

    const keys = [
      ['Space', 'Play / pause'], ['← →', 'Previous / next frame'], ['Shift + ← →', '1 second back / forward'],
      ['↑ ↓', 'Previous / next cut'], ['Home / End', 'Start / end'], ['S', 'Split at playhead'],
      ['T', 'Add text layer'], ['Shift + drag', 'Keep aspect ratio (resize / crop)'],
      ['R', 'Toggle shape ratio lock'], ['V / C', 'Select / razor tool'], ['N', 'Snap on / off'],
      ['Del', 'Delete selected'], ['Alt + drag', 'Move one side of a linked clip'],
      ['Ctrl + wheel', 'Zoom timeline'], ['Ctrl + Z / Y', 'Undo / redo'],
    ];
    return el('div', { class: 'insp-section' },
      el('h3', {}, 'Project'),
      el('div', { class: 'field' }, el('label', {}, 'Resolution'), resSel),
      el('div', { class: 'field' }, el('label', {}, 'Frame rate'), fpsSel),
      el('p', { class: 'muted small' }, 'The first video you add sets these automatically, until you change them.'),
      el('h4', {}, 'Shortcuts'),
      el('div', { class: 'keys' }, keys.map(([k, d]) => el('div', { class: 'key-row' }, el('kbd', {}, k), el('span', {}, d)))));
  }

  refreshValues() { /* inputs are the source of truth while focused */ }
}

const ALIGN_ICONS = {
  left: '<svg viewBox="0 0 24 24"><path d="M3 6h18M3 12h12M3 18h15"/></svg>',
  center: '<svg viewBox="0 0 24 24"><path d="M3 6h18M6 12h12M4.5 18h15"/></svg>',
  right: '<svg viewBox="0 0 24 24"><path d="M3 6h18M9 12h12M6 18h15"/></svg>',
};

const round2 = v => Math.round(v * 100) / 100;
export { clipEnd };

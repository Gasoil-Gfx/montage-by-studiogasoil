import {
  state, emit, commit, selectedClips, mediaById, clipDur, clipEnd, linkedOf, unlink, relinkSelection, clampScale,
} from './store.js';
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
    if (!force && this.root.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') {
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
    if (v.length === 1) R.append(this.videoPanel(v[0]));
    if (a.length === 1) R.append(this.audioPanel(a[0]));
    if (v.length === 1 && a.length === 1 && (!v[0].linkId || v[0].linkId !== a[0].linkId)) {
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

  header(c, kind) {
    const m = mediaById(c.mediaId);
    return [
      el('div', { class: 'insp-title' },
        el('span', { class: `badge ${c.type}` }, kind + (c.track + 1)),
        el('span', { class: 'insp-name', title: m ? m.path : '' }, m ? m.name : 'Missing media')),
      el('div', { class: 'insp-times' },
        el('div', {}, el('span', { class: 'muted' }, 'Start'), el('span', { class: 'mono' }, fmtTC(c.start, state.project.fps))),
        el('div', {}, el('span', { class: 'muted' }, 'Length'), el('span', { class: 'mono' }, fmtTC(clipDur(c), state.project.fps))),
        el('div', {}, el('span', { class: 'muted' }, 'Source in'), el('span', { class: 'mono' }, fmtTC(c.in, state.project.fps)))),
    ];
  }

  videoPanel(c) {
    const m = mediaById(c.mediaId);
    const sec = el('div', { class: 'insp-section' }, ...this.header(c, 'V'));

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
    sec.append(this.slider({
      label: 'Scale', min: 0.1, max: 4, step: 0.01, value: c.scale, unit: '%',
      fmt: v => v * 100, parse: v => v / 100, onChange: v => { c.scale = clampScale(v); },
    }));
    sec.append(el('div', { class: 'grid2' },
      this.numberField('X', c.x, 'px', v => { c.x = Math.round(v); }),
      this.numberField('Y', c.y, 'px', v => { c.y = Math.round(v); })));
    const P = state.project;
    const fitFill = fill => {
      const sw = m.width * (1 - c.crop.l - c.crop.r), sh = m.height * (1 - c.crop.t - c.crop.b);
      const fit = Math.min(P.width / sw, P.height / sh), fl = Math.max(P.width / sw, P.height / sh);
      commit(); c.scale = fill ? fl / fit : 1; c.x = 0; c.y = 0; emit('clipprops'); this.render();
    };
    sec.append(el('div', { class: 'btn-row' },
      el('button', { onclick: () => fitFill(false), title: 'Whole picture visible' }, 'Fit'),
      el('button', { onclick: () => fitFill(true), title: 'Fill the frame, cropping edges' }, 'Fill'),
      el('button', { onclick: () => { commit(); c.x = 0; c.y = 0; emit('clipprops'); this.render(); } }, 'Center')));
    sec.append(el('p', { class: 'muted small' }, 'Tip: drag the picture in the preview to move it.'));
    sec.append(this.linkRow(c));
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
      ['V / C', 'Select / razor tool'], ['N', 'Snap on / off'], ['Del', 'Delete selected'],
      ['Alt + drag', 'Move one side of a linked clip'], ['Ctrl + wheel', 'Zoom timeline'], ['Ctrl + Z / Y', 'Undo / redo'],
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

const round2 = v => Math.round(v * 100) / 100;
export { clipEnd };

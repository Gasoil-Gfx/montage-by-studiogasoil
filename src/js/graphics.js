// Shared Canvas 2D renderer for Text & Preset Shape layers.
// Used both for real-time preview (player.js) and pixel-identical PNG export (exporter.js).

export const TEXT_FONTS = [
  ['"Segoe UI", system-ui, -apple-system, Roboto, sans-serif', 'Sans (Clean)'],
  ['Impact, "Arial Black", sans-serif', 'Impact (Bold)'],
  ['Georgia, "Times New Roman", serif', 'Serif'],
  ['ui-monospace, "Cascadia Mono", Consolas, monospace', 'Monospace'],
  ['"Trebuchet MS", Verdana, sans-serif', 'Trebuchet'],
];

export const COLOR_SWATCHES = ['#ffffff', '#000000', '#b6f53c', '#5cffea', '#ffd400', '#f25563', '#1f8a4c'];

const RECENT_COLORS_KEY = 'montage.recentColors';
const MAX_RECENT_COLORS = 10;

export function getRecentColors() {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_COLORS_KEY) || '[]');
    if (Array.isArray(raw)) return raw.filter(c => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c)).slice(0, MAX_RECENT_COLORS);
  } catch { /* ignore */ }
  return [];
}

export function addRecentColor(hex) {
  if (typeof hex !== 'string') return getRecentColors();
  const norm = hex.trim().toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(norm)) return getRecentColors();
  const list = [norm, ...getRecentColors().filter(c => c !== norm)].slice(0, MAX_RECENT_COLORS);
  try { localStorage.setItem(RECENT_COLORS_KEY, JSON.stringify(list)); } catch { /* ignore */ }
  return list;
}

export const TEXT_STYLES = [
  {
    name: 'Classic',
    preview: { bg: '#1b1d24' },
    apply: { font: TEXT_FONTS[0][0], weight: '700', italic: false, color: '#ffffff', strokeColor: '#000000', strokeWidth: 4, bgEnabled: false, shadow: false },
  },
  {
    name: 'Bold Impact',
    preview: { bg: '#1b1d24' },
    apply: { font: TEXT_FONTS[1][0], weight: '800', italic: false, size: 108, color: '#ffffff', strokeColor: '#000000', strokeWidth: 7, bgEnabled: false, shadow: false },
  },
  {
    name: 'Subtitle',
    preview: { bg: '#1f2622' },
    apply: { font: TEXT_FONTS[0][0], weight: '600', italic: false, size: 54, color: '#f4f5f7', strokeWidth: 0, bgEnabled: true, bgColor: '#0a0a0c', bgOpacity: 0.82, bgRadius: 10, shadow: false },
  },
  {
    name: 'Lime Tag',
    preview: { bg: '#161b12' },
    apply: { font: TEXT_FONTS[0][0], weight: '800', italic: false, color: '#0a0a0c', strokeWidth: 0, bgEnabled: true, bgColor: '#b6f53c', bgOpacity: 1, bgRadius: 12, shadow: false },
  },
  {
    name: 'Gold Pop',
    preview: { bg: '#1e1b11' },
    apply: { font: TEXT_FONTS[1][0], weight: '800', italic: false, color: '#ffd400', strokeColor: '#000000', strokeWidth: 6, bgEnabled: false, shadow: false },
  },
  {
    name: 'Mint Pill',
    preview: { bg: '#101d1b' },
    apply: { font: TEXT_FONTS[0][0], weight: '700', italic: false, color: '#0a0a0c', strokeWidth: 0, bgEnabled: true, bgColor: '#5cffea', bgOpacity: 1, bgRadius: 24, shadow: false },
  },
  {
    name: 'Clean Sans',
    preview: { bg: '#1b1d24' },
    apply: { font: TEXT_FONTS[0][0], weight: '600', italic: false, color: '#f4f5f7', strokeWidth: 0, bgEnabled: false, shadow: false },
  },
  {
    name: 'Editorial',
    preview: { bg: '#1a191f' },
    apply: { font: TEXT_FONTS[2][0], weight: '700', italic: true, color: '#f4f5f7', strokeColor: '#000000', strokeWidth: 2, bgEnabled: false, shadow: false },
  },
];

export const SHAPE_PRESETS = [
  {
    id: 'rect', label: 'Rectangle', w: 420, h: 240, radius: 16, fill: '#b6f53c', fillEnabled: true, strokeWidth: 0,
    icon: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="3"/></svg>',
  },
  {
    id: 'circle', label: 'Circle', w: 280, h: 280, radius: 0, fill: '#5cffea', fillEnabled: true, strokeWidth: 0,
    icon: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/></svg>',
  },
  {
    id: 'triangle', label: 'Triangle', w: 300, h: 260, radius: 0, fill: '#ffd400', fillEnabled: true, strokeWidth: 0,
    icon: '<svg viewBox="0 0 24 24"><path d="M12 4L21 20H3z"/></svg>',
  },
  {
    id: 'arrow', label: 'Arrow', w: 360, h: 150, radius: 0, fill: '#b6f53c', fillEnabled: true, strokeWidth: 0,
    icon: '<svg viewBox="0 0 24 24"><path d="M4 12h14M13 6l6 6-6 6"/></svg>',
  },
  {
    id: 'star', label: 'Star', w: 280, h: 280, radius: 0, fill: '#ffd400', fillEnabled: true, strokeWidth: 0,
    icon: '<svg viewBox="0 0 24 24"><path d="M12 3l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.8 6.1 21l1.2-6.5L2.5 9.9 9.1 9z"/></svg>',
  },
  {
    id: 'line', label: 'Line', w: 480, h: 16, radius: 8, fill: '#f4f5f7', fillEnabled: true, strokeWidth: 0,
    icon: '<svg viewBox="0 0 24 24"><path d="M4 12h16"/></svg>',
  },
  {
    id: 'badge', label: 'Pill', w: 360, h: 110, radius: 55, fill: '#1f8a4c', fillEnabled: true, strokeWidth: 0,
    icon: '<svg viewBox="0 0 24 24"><rect x="3" y="7" width="18" height="10" rx="5"/></svg>',
  },
];

export const shapePresetById = id => SHAPE_PRESETS.find(s => s.id === id) || SHAPE_PRESETS[0];

function roundRectPath(ctx, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function buildShapePath(ctx, c) {
  const w = Math.max(4, c.w || 200);
  const h = Math.max(4, c.h || 200);
  const hw = w / 2, hh = h / 2;

  switch (c.shape) {
    case 'circle':
      ctx.beginPath();
      ctx.ellipse(0, 0, hw, hh, 0, 0, Math.PI * 2);
      ctx.closePath();
      break;
    case 'triangle':
      ctx.beginPath();
      ctx.moveTo(0, -hh);
      ctx.lineTo(hw, hh);
      ctx.lineTo(-hw, hh);
      ctx.closePath();
      break;
    case 'arrow': {
      const headW = Math.min(w * 0.42, h * 0.95);
      const shaftHalfH = h * 0.2;
      const bodyEnd = hw - headW;
      ctx.beginPath();
      ctx.moveTo(-hw, -shaftHalfH);
      ctx.lineTo(bodyEnd, -shaftHalfH);
      ctx.lineTo(bodyEnd, -hh);
      ctx.lineTo(hw, 0);
      ctx.lineTo(bodyEnd, hh);
      ctx.lineTo(bodyEnd, shaftHalfH);
      ctx.lineTo(-hw, shaftHalfH);
      ctx.closePath();
      break;
    }
    case 'star': {
      const spikes = 5;
      ctx.beginPath();
      for (let i = 0; i < spikes * 2; i++) {
        const ang = (i * Math.PI) / spikes - Math.PI / 2;
        const r = i % 2 === 0 ? 1 : 0.42;
        const px = Math.cos(ang) * hw * r;
        const py = Math.sin(ang) * hh * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      break;
    }
    case 'badge':
    case 'line':
      roundRectPath(ctx, -hw, -hh, w, h, Math.min(hw, hh));
      break;
    case 'rect':
    default:
      roundRectPath(ctx, -hw, -hh, w, h, c.radius || 0);
      break;
  }
}

function textFontStr(c) {
  return `${c.italic ? 'italic ' : ''}${c.weight || '700'} ${Math.max(8, c.size || 64)}px ${c.font || TEXT_FONTS[0][0]}`;
}

export function measureGraphicBox(ctx, c, projW, projH) {
  const cx = projW / 2 + (c.x || 0);
  const cy = projH / 2 + (c.y || 0);
  if (c.kind === 'shape') {
    const w = Math.max(4, c.w || 200);
    const h = Math.max(4, c.h || 200);
    return { cx, cy, w, h };
  }
  const lines = String(c.text || '').split('\n');
  const size = Math.max(8, c.size || 64);
  const lineH = size * 1.24;
  ctx.save();
  ctx.font = textFontStr(c);
  let textW = 0;
  for (const line of lines) {
    const m = ctx.measureText(line || ' ');
    if (m.width > textW) textW = m.width;
  }
  ctx.restore();
  textW = Math.max(size * 0.8, textW);
  const textH = Math.max(lineH, lines.length * lineH);
  const padX = c.bgEnabled ? (c.bgPadX ?? 28) : 14;
  const padY = c.bgEnabled ? (c.bgPadY ?? 14) : 10;
  return { cx, cy, w: textW + padX * 2, h: textH + padY * 2, lines, lineH, textW, textH, padX, padY };
}

export function drawGraphic(ctx, c, projW, projH, scale = 1) {
  const m = measureGraphicBox(ctx, c, projW, projH);
  ctx.save();
  ctx.scale(scale, scale);
  ctx.translate(m.cx, m.cy);
  if (c.rotation) ctx.rotate((c.rotation * Math.PI) / 180);

  if (c.kind === 'shape') {
    buildShapePath(ctx, c);
    if (c.fillEnabled !== false) {
      ctx.fillStyle = c.fill || '#b6f53c';
      ctx.fill();
    }
    if (c.strokeWidth > 0) {
      ctx.lineWidth = c.strokeWidth;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.strokeStyle = c.strokeColor || '#f4f5f7';
      ctx.stroke();
    }
  } else if (c.kind === 'text') {
    if (c.bgEnabled) {
      ctx.save();
      ctx.globalAlpha *= c.bgOpacity !== undefined ? c.bgOpacity : 0.75;
      roundRectPath(ctx, -m.w / 2, -m.h / 2, m.w, m.h, c.bgRadius ?? 12);
      ctx.fillStyle = c.bgColor || '#0a0a0c';
      ctx.fill();
      ctx.restore();
    }

    const size = Math.max(8, c.size || 64);
    ctx.font = textFontStr(c);
    ctx.textBaseline = 'middle';
    ctx.textAlign = c.align || 'center';
    const tx = c.align === 'left' ? -m.textW / 2 : c.align === 'right' ? m.textW / 2 : 0;
    const startY = -m.textH / 2 + m.lineH / 2;

    if (c.shadow) {
      ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
      ctx.shadowBlur = Math.max(4, size * 0.14);
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = Math.max(2, size * 0.05);
    }

    if (c.strokeWidth > 0) {
      ctx.lineJoin = 'round';
      ctx.miterLimit = 2;
      ctx.lineWidth = c.strokeWidth * 2;
      ctx.strokeStyle = c.strokeColor || '#0a0a0c';
      m.lines.forEach((line, i) => {
        if (line) ctx.strokeText(line, tx, startY + i * m.lineH);
      });
    }

    ctx.fillStyle = c.color || '#f4f5f7';
    m.lines.forEach((line, i) => {
      if (line) ctx.fillText(line, tx, startY + i * m.lineH);
    });
  }

  ctx.restore();
}

/** Render a graphic clip onto a full-resolution transparent PNG (base64 payload without data URL prefix). */
export function renderGraphicPng(c, projW, projH) {
  const cv = document.createElement('canvas');
  cv.width = Math.max(2, Math.round(projW / 2) * 2);
  cv.height = Math.max(2, Math.round(projH / 2) * 2);
  const ctx = cv.getContext('2d');
  drawGraphic(ctx, c, cv.width, cv.height, 1);
  return cv.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
}

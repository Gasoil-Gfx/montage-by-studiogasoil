export const uid = () => Math.random().toString(36).slice(2, 10);
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const pad = n => String(n).padStart(2, '0');

// HH:MM:SS:FF
export function fmtTC(t, fps) {
  t = Math.max(0, t || 0);
  let s = Math.floor(t + 1e-6);
  let ff = Math.floor((t - s) * fps + 1e-4);
  if (ff >= Math.round(fps)) { ff = 0; s += 1; }
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}:${pad(ff)}`;
}

// Compact m:ss for media durations
export function fmtDur(t) {
  t = Math.max(0, t || 0);
  const s = Math.round(t);
  const h = Math.floor(s / 3600);
  return h ? `${h}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}` : `${Math.floor(s / 60)}:${pad(s % 60)}`;
}

export function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'html') e.innerHTML = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) e.append(c);
  return e;
}

let toastTimer;
export function toast(msg, kind = 'info', ms = 3200) {
  const s = document.getElementById('toast');
  s.textContent = msg;
  s.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { s.className = 'toast'; }, ms);
}

export function setStatus(msg) {
  document.getElementById('status-text').textContent = msg || '';
}

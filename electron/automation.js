// Local automation bridge for the Montage MCP server (see mcp/README.md).
//
// Off by default. When enabled (launch with --automation, or MONTAGE_AUTOMATION=1) it:
//   * listens on 127.0.0.1 only, on a random port,
//   * requires a random bearer token, written with the port to a per-user discovery file
//     (~/.montage/automation.json, readable only by the current user),
//   * rejects browser-originated requests (any Origin header, or a Host other than 127.0.0.1/localhost),
//   * runs a few commands here in the main process and forwards everything else to the renderer,
//     where src/js/automation.js applies them through the same store functions the UI uses.
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ipcMain } = require('electron');

const DISCOVERY_FILE = process.env.MONTAGE_AUTOMATION_FILE ||
  path.join(os.homedir(), '.montage', 'automation.json');
const MAX_BODY = 8 * 1024 * 1024;
const DEFAULT_TIMEOUT = 120000;
const MAX_TIMEOUT = 30 * 60 * 1000;

function wantsAutomation(argv = process.argv, additionalData = null) {
  return (additionalData && additionalData.automation === true) ||
    argv.includes('--automation') || process.env.MONTAGE_AUTOMATION === '1';
}

function createAutomation({ app, getWindow, ff, quit }) {
  let server = null;
  let token = null;
  let port = 0;
  let rendererReady = false;
  let readyWaiters = [];
  const pending = new Map();
  let seq = 0;

  // ---------- renderer channel ----------
  const isOurSender = e => {
    const w = getWindow();
    return !!w && !w.isDestroyed() && e.sender === w.webContents;
  };

  ipcMain.on('automation:ready', e => {
    if (!isOurSender(e)) return;
    rendererReady = true;
    const waiters = readyWaiters;
    readyWaiters = [];
    waiters.forEach(w => w.resolve());
  });

  ipcMain.on('automation:reply', (e, id, payload) => {
    if (!isOurSender(e)) return;
    const p = pending.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    pending.delete(id);
    if (payload && payload.ok) p.resolve(payload.result);
    else p.reject(new Error((payload && payload.error) || 'Unknown error'));
  });

  function rejectAll(msg) {
    for (const [id, p] of pending) { clearTimeout(p.timer); p.reject(new Error(msg)); pending.delete(id); }
  }

  /** Call when a BrowserWindow is created so reloads and crashes are noticed. */
  function attachWindow(win) {
    rendererReady = false;
    win.webContents.on('did-start-loading', () => { rendererReady = false; rejectAll('Montage window reloaded'); });
    win.webContents.on('render-process-gone', () => { rendererReady = false; rejectAll('Montage window crashed'); });
    win.on('closed', () => { rendererReady = false; rejectAll('Montage window closed'); });
    if (server) win.webContents.setBackgroundThrottling(false);
  }

  function waitReady(ms) {
    if (rendererReady) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const w = { resolve: () => { clearTimeout(t); resolve(); } };
      const t = setTimeout(() => {
        readyWaiters = readyWaiters.filter(x => x !== w);
        reject(new Error('Montage window is not ready'));
      }, ms);
      readyWaiters.push(w);
    });
  }

  async function callRenderer(method, params, timeoutMs) {
    await waitReady(20000);
    const win = getWindow();
    if (!win || win.isDestroyed()) throw new Error('Montage window is not open');
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timed out waiting for Montage to finish "${method}"`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      win.webContents.send('automation:call', { id, method, params: params || {} });
    });
  }

  // ---------- commands handled in the main process ----------
  const mainHandlers = {
    'app.info': () => {
      const win = getWindow();
      return {
        app: 'montage',
        version: app.getVersion(),
        pid: process.pid,
        platform: process.platform,
        rendererReady,
        window: win && !win.isDestroyed()
          ? { visible: win.isVisible(), minimized: win.isMinimized(), focused: win.isFocused(), bounds: win.getBounds() }
          : null,
        exporting: ff.isExporting(),
      };
    },

    'app.focus': () => {
      const win = getWindow();
      if (!win || win.isDestroyed()) throw new Error('Montage window is not open');
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      return { focused: true };
    },

    'app.screenshot': async ({ maxWidth = 1600 } = {}) => {
      const win = getWindow();
      if (!win || win.isDestroyed()) throw new Error('Montage window is not open');
      if (win.isMinimized()) win.restore();
      if (!win.isVisible()) win.showInactive();
      let img = await win.webContents.capturePage();
      if (img.isEmpty()) throw new Error('Could not capture the window (is it visible on screen?)');
      const size = img.getSize();
      const mw = Math.max(320, Math.min(3840, Number(maxWidth) || 1600));
      if (size.width > mw) img = img.resize({ width: mw, quality: 'good' });
      const out = img.getSize();
      return { mimeType: 'image/jpeg', data: img.toJPEG(82).toString('base64'), width: out.width, height: out.height };
    },

    'app.quit': ({ discard_changes } = {}) => {
      if (!quit) throw new Error('Quitting is not supported');
      return quit(discard_changes === true);
    },

    'media.probe': async ({ path: p } = {}) => {
      if (typeof p !== 'string' || !p) throw new Error('path is required');
      if (!fs.existsSync(p)) throw new Error(`File not found: ${p}`);
      return ff.probe(p);
    },

    'media.analyze': async ({ path: p, silence, scenes } = {}) => {
      if (typeof p !== 'string' || !p) throw new Error('path is required');
      if (!fs.existsSync(p)) throw new Error(`File not found: ${p}`);
      const info = await ff.probe(p);
      const out = { path: p, duration: info.duration, hasVideo: info.hasVideo, hasAudio: info.hasAudio };
      if (silence && info.hasAudio) {
        Object.assign(out, await ff.detectSilence(p, { ...silence, duration: info.duration }));
      } else if (silence) {
        out.silences = [];
        out.note = 'File has no audio stream';
      }
      if (scenes && info.hasVideo && !info.isImage) Object.assign(out, await ff.detectScenes(p, scenes));
      else if (scenes) out.scenes = [];
      return out;
    },
  };

  async function dispatch(method, params, timeoutMs) {
    if (typeof method !== 'string' || !method) throw new Error('method is required');
    const t = Math.min(MAX_TIMEOUT, Math.max(1000, Number(timeoutMs) || DEFAULT_TIMEOUT));
    if (Object.prototype.hasOwnProperty.call(mainHandlers, method)) return mainHandlers[method](params || {});
    return callRenderer(method, params, t);
  }

  // ---------- HTTP server ----------
  function authorized(req) {
    const h = String(req.headers.authorization || '');
    const m = /^Bearer\s+(.+)$/.exec(h);
    if (!m || !token) return false;
    const a = Buffer.from(m[1]);
    const b = Buffer.from(token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  function handle(req, res) {
    const send = (code, obj) => {
      const body = JSON.stringify(obj);
      res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' });
      res.end(body);
    };
    const host = String(req.headers.host || '');
    if (req.headers.origin || (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)) {
      return send(403, { ok: false, error: 'Forbidden' });
    }
    if (!authorized(req)) return send(401, { ok: false, error: 'Unauthorized' });

    if (req.method === 'GET' && req.url === '/health') {
      return send(200, { ok: true, result: mainHandlers['app.info']() });
    }
    if (req.method !== 'POST' || req.url !== '/rpc') return send(404, { ok: false, error: 'Not found' });

    const chunks = [];
    let size = 0;
    let aborted = false;
    req.on('data', d => {
      size += d.length;
      if (size > MAX_BODY) { aborted = true; send(413, { ok: false, error: 'Request too large' }); req.destroy(); return; }
      chunks.push(d);
    });
    req.on('end', () => {
      if (aborted) return;
      let msg;
      try { msg = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(400, { ok: false, error: 'Invalid JSON' }); }
      dispatch(msg.method, msg.params, msg.timeoutMs)
        .then(result => send(200, { ok: true, result: result === undefined ? null : result }))
        .catch(err => send(200, { ok: false, error: String((err && err.message) || err) }));
    });
  }

  function writeDiscovery() {
    const dir = path.dirname(DISCOVERY_FILE);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${DISCOVERY_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({
      app: 'montage', port, token, pid: process.pid, version: app.getVersion(), startedAt: new Date().toISOString(),
    }, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, DISCOVERY_FILE);
    try { fs.chmodSync(DISCOVERY_FILE, 0o600); } catch { /* best effort on Windows */ }
  }

  function removeDiscovery() {
    try {
      const d = JSON.parse(fs.readFileSync(DISCOVERY_FILE, 'utf8'));
      if (d && d.pid === process.pid) fs.unlinkSync(DISCOVERY_FILE);
    } catch { /* already gone */ }
  }

  function enable() {
    if (server) return Promise.resolve({ port, file: DISCOVERY_FILE });
    token = crypto.randomBytes(32).toString('hex');
    server = http.createServer(handle);
    server.keepAliveTimeout = 5000;
    server.requestTimeout = 0; // long-running calls (exports, analysis) are bounded by dispatch timeouts instead
    return new Promise((resolve, reject) => {
      server.once('error', err => { server = null; reject(err); });
      server.listen(Number(process.env.MONTAGE_AUTOMATION_PORT) || 0, '127.0.0.1', () => {
        port = server.address().port;
        try { writeDiscovery(); } catch (err) { server.close(); server = null; return reject(err); }
        const win = getWindow();
        if (win && !win.isDestroyed()) win.webContents.setBackgroundThrottling(false);
        resolve({ port, file: DISCOVERY_FILE });
      });
    });
  }

  function disable() {
    if (!server) return;
    try { server.close(); } catch { /* ignore */ }
    server = null;
    token = null;
    removeDiscovery();
    rejectAll('Automation disabled');
  }

  return { enable, disable, attachWindow, get enabled() { return !!server; }, file: DISCOVERY_FILE };
}

module.exports = { createAutomation, wantsAutomation, DISCOVERY_FILE };

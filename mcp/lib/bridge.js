// Finds a running Montage with automation enabled, or launches one, and sends it commands.
'use strict';

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const DISCOVERY_FILE = process.env.MONTAGE_AUTOMATION_FILE ||
  path.join(os.homedir(), '.montage', 'automation.json');
const LAUNCH_TIMEOUT = Number(process.env.MONTAGE_LAUNCH_TIMEOUT_MS) || 60000;

const sleep = ms => new Promise(r => setTimeout(r, ms));

function readDiscovery() {
  try {
    const d = JSON.parse(fs.readFileSync(DISCOVERY_FILE, 'utf8'));
    if (d && d.app === 'montage' && d.port && d.token) return d;
  } catch { /* missing or partial */ }
  return null;
}

function request(conn, method, urlPath, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1',
      port: conn.port,
      path: urlPath,
      method,
      headers: {
        Authorization: `Bearer ${conn.token}`,
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}),
      },
      timeout: timeoutMs,
    }, res => {
      const chunks = [];
      res.on('data', d => chunks.push(d));
      res.on('end', () => {
        let json;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {
          return reject(Object.assign(new Error(`Bad response from Montage (HTTP ${res.statusCode})`), { code: 'EBADRESPONSE' }));
        }
        if (res.statusCode === 401) return reject(Object.assign(new Error('Montage rejected the automation token'), { code: 'EAUTH' }));
        resolve(json);
      });
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('Timed out waiting for Montage'), { code: 'ETIMEDOUT' })));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

/** Resolve the program to launch: MONTAGE_APP (installed build) or this repo's Electron in dev. */
function launchCommand(repoRoot) {
  const extra = (process.env.MONTAGE_EXTRA_ARGS || '').split(/\s+/).filter(Boolean);
  let app = process.env.MONTAGE_APP;
  if (app) {
    if (/\.app\/?$/i.test(app)) { // macOS bundle: run the binary inside so --automation reaches it
      const dir = path.join(app, 'Contents', 'MacOS');
      const bin = fs.existsSync(dir) && fs.readdirSync(dir).find(f => !f.startsWith('.'));
      if (!bin) throw new Error(`Could not find the executable inside ${app}`);
      app = path.join(dir, bin);
    }
    if (!fs.existsSync(app)) throw new Error(`MONTAGE_APP does not exist: ${app}`);
    return { cmd: app, args: ['--automation', ...extra] };
  }
  let electron;
  try {
    electron = require(path.join(repoRoot, 'node_modules', 'electron'));
  } catch {
    throw new Error(`Electron is not installed in ${repoRoot}. Run "npm install" there, or set MONTAGE_APP to an installed Montage executable.`);
  }
  return { cmd: electron, args: [repoRoot, '--automation', ...extra] };
}

class Bridge {
  constructor({ repoRoot, log }) {
    this.repoRoot = repoRoot;
    this.log = log || (() => {});
    this.conn = null;
    this.launching = null;
    this.queue = Promise.resolve();
  }

  async health(conn, timeoutMs = 2000) {
    try {
      const r = await request(conn, 'GET', '/health', undefined, timeoutMs);
      return r && r.ok ? r.result : null;
    } catch { return null; }
  }

  /** Connect to a running Montage (launching it if allowed). Returns the health info. */
  async ensure({ launch = true } = {}) {
    if (this.conn) {
      const h = await this.health(this.conn);
      if (h) return h;
      this.conn = null;
    }
    const d = readDiscovery();
    if (d) {
      const h = await this.health(d);
      if (h) { this.conn = d; return h; }
    }
    if (!launch) return null;
    if (process.env.MONTAGE_NO_LAUNCH === '1') {
      throw new Error('Montage is not running with automation enabled. Open Montage (it will be detected) or unset MONTAGE_NO_LAUNCH.');
    }
    if (!this.launching) this.launching = this.launch().finally(() => { this.launching = null; });
    return this.launching;
  }

  async launch() {
    const { cmd, args } = launchCommand(this.repoRoot);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE; // set by some MCP hosts; it would start Electron as plain Node
    delete env.ELECTRON_NO_ATTACH_CONSOLE;
    this.log(`launching Montage: ${cmd} ${args.join(' ')}`);
    const child = spawn(cmd, args, { cwd: this.repoRoot, env, detached: true, stdio: 'ignore', windowsHide: false });
    let spawnError = null;
    child.on('error', e => { spawnError = e; });
    child.unref();

    const deadline = Date.now() + LAUNCH_TIMEOUT;
    while (Date.now() < deadline) {
      if (spawnError) throw new Error(`Could not start Montage: ${spawnError.message}`);
      await sleep(300);
      // If Montage was already open, this launch just hands --automation to that window,
      // so any live endpoint in the discovery file is the one we want.
      const d = readDiscovery();
      const h = d && await this.health(d, 1500);
      if (h && h.rendererReady) { this.conn = d; return h; }
    }
    throw new Error('Montage did not start in time. Is it installed (npm install) and able to open a window?');
  }

  /** Send a command. Calls are serialized so edits and frame captures never interleave. */
  call(method, params = {}, { timeoutMs = 120000, serialize = true } = {}) {
    const run = () => this.send(method, params, timeoutMs);
    if (!serialize) return run();
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  async send(method, params, timeoutMs, retried = false) {
    await this.ensure();
    let res;
    try {
      res = await request(this.conn, 'POST', '/rpc', { method, params, timeoutMs }, timeoutMs + 10000);
    } catch (err) {
      // Only retry when nothing can have run: refused connection or stale token (Montage restarted).
      if (!retried && (err.code === 'ECONNREFUSED' || err.code === 'EAUTH')) {
        this.conn = null;
        return this.send(method, params, timeoutMs, true);
      }
      throw err;
    }
    if (!res.ok) throw new Error(res.error || 'Montage reported an error');
    return res.result;
  }
}

module.exports = { Bridge, DISCOVERY_FILE, readDiscovery };

// Self-contained direct in-app updater (main process only, zero external dependencies).
// Checks GitHub Releases, downloads the platform package with progress, and applies it in-place
// without requiring users to manually visit GitHub or click through an installer wizard.

const { spawn, execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const os = require('os');
const path = require('path');

const REPO_SLUG = 'Gasoil-Gfx/montage-by-studiogasoil';

function isNewerVersion(latest, current) {
  const a = String(latest || '').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
  const b = String(current || '').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0, y = b[i] || 0;
    if (x !== y) return x > y;
  }
  return false;
}

function detectInstallTarget(isPackaged, platform = process.platform, arch = process.arch, env = process.env) {
  if (platform === 'win32') {
    if (env.PORTABLE_EXECUTABLE_FILE) {
      return { assetName: 'Montage-Windows-Portable.exe', kind: isPackaged ? 'win-portable' : 'manual' };
    }
    return { assetName: 'Montage-Windows-Setup.exe', kind: isPackaged ? 'win-nsis' : 'manual' };
  }
  if (platform === 'darwin') {
    const a = arch === 'arm64' ? 'arm64' : 'x64';
    return {
      assetName: `Montage-macOS-${a}.zip`,
      fallbackAssetName: `Montage-macOS-${a}.dmg`,
      kind: isPackaged ? 'mac-zip' : 'manual',
    };
  }
  if (platform === 'linux') {
    return {
      assetName: 'Montage-Linux-x64.AppImage',
      kind: isPackaged && env.APPIMAGE ? 'linux-appimage' : 'manual',
    };
  }
  return { assetName: '', kind: 'manual' };
}

function pickAsset(assets = [], target) {
  const find = name => name && assets.find(a => a && a.name === name && a.browser_download_url);
  const primary = find(target.assetName);
  if (primary) return { name: primary.name, url: primary.browser_download_url, size: primary.size || 0, kind: target.kind };
  const fallback = find(target.fallbackAssetName);
  if (fallback) return { name: fallback.name, url: fallback.browser_download_url, size: fallback.size || 0, kind: 'manual' };
  return null;
}

function checkForUpdates({ currentVersion, isPackaged, apiUrl }) {
  return new Promise(resolve => {
    const url = apiUrl || `https://api.github.com/repos/${REPO_SLUG}/releases/latest`;
    const req = https.get(url, {
      headers: { 'User-Agent': `Montage/${currentVersion}`, Accept: 'application/vnd.github+json' },
      timeout: 8000,
    }, res => {
      if (res.statusCode !== 200) { res.resume(); return resolve({ status: 'error', current: currentVersion }); }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; if (body.length > 262144) res.destroy(); });
      res.on('end', () => {
        try {
          const rel = JSON.parse(body);
          const latest = String(rel.tag_name || '').replace(/^v/i, '');
          if (!latest || !isNewerVersion(latest, currentVersion)) {
            return resolve({ status: 'up-to-date', current: currentVersion, latest: latest || currentVersion });
          }
          const target = detectInstallTarget(isPackaged);
          const asset = pickAsset(rel.assets, target);
          const releaseUrl = rel.html_url || `https://github.com/${REPO_SLUG}/releases/latest`;
          const update = {
            current: currentVersion,
            latest,
            assetName: asset ? asset.name : '',
            size: asset ? asset.size : 0,
            kind: asset ? asset.kind : 'manual',
            canDirectInstall: !!(asset && asset.kind !== 'manual'),
            url: asset ? asset.url : releaseUrl,
            releaseUrl,
            notes: String(rel.body || '').trim(),
          };
          resolve({ status: 'available', current: currentVersion, update });
        } catch {
          resolve({ status: 'error', current: currentVersion });
        }
      });
    });
    req.on('error', () => resolve({ status: 'error', current: currentVersion }));
    req.on('timeout', () => { req.destroy(); resolve({ status: 'error', current: currentVersion }); });
  });
}

let activeDownload = null;

function downloadFile(url, destPath, { expectedSize = 0, userAgent = 'Montage', onProgress = () => {}, maxRedirects = 6, allowHttp = false } = {}) {
  return new Promise((resolve, reject) => {
    let canceled = false;
    let currentReq = null;
    let outStream = null;
    const partPath = destPath + '.part';

    const cleanupPart = () => {
      try { if (outStream) outStream.destroy(); } catch {}
      try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch {}
    };

    const controller = {
      cancel() {
        canceled = true;
        try { if (currentReq) currentReq.destroy(); } catch {}
        cleanupPart();
        reject(Object.assign(new Error('Update download canceled.'), { canceled: true }));
      },
    };
    activeDownload = controller;

    const finish = (err, result) => {
      if (activeDownload === controller) activeDownload = null;
      if (err) { cleanupPart(); reject(err); }
      else resolve(result);
    };

    const fetchUrl = (targetUrl, hops) => {
      if (canceled) return;
      if (hops > maxRedirects) return finish(new Error('Too many redirects while downloading update.'));
      let parsed;
      try { parsed = new URL(targetUrl); } catch { return finish(new Error('Invalid update URL.')); }
      if (parsed.protocol !== 'https:' && !(allowHttp && parsed.protocol === 'http:')) {
        return finish(new Error('Refusing non-HTTPS update URL.'));
      }
      const mod = parsed.protocol === 'http:' ? require('http') : https;
      currentReq = mod.get(targetUrl, { headers: { 'User-Agent': userAgent }, timeout: 30000 }, res => {
        if (canceled) { res.resume(); return; }
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          const next = new URL(res.headers.location, targetUrl).href;
          return fetchUrl(next, hops + 1);
        }
        if (res.statusCode !== 200) {
          res.resume();
          return finish(new Error(`Download failed (HTTP ${res.statusCode}).`));
        }
        const total = parseInt(res.headers['content-length'], 10) || expectedSize || 0;
        let received = 0;
        let lastEmit = 0;

        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        outStream = fs.createWriteStream(partPath);
        res.on('data', chunk => {
          if (canceled) return;
          received += chunk.length;
          const now = Date.now();
          if (now - lastEmit >= 80 || (total && received >= total)) {
            lastEmit = now;
            onProgress({ stage: 'downloading', received, total, progress: total > 0 ? Math.min(1, received / total) : 0 });
          }
        });
        outStream.on('error', err => finish(err));
        res.on('error', err => finish(err));
        outStream.on('finish', () => {
          if (canceled) return;
          if (received === 0) return finish(new Error('Downloaded update file is empty.'));
          try {
            if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
            fs.renameSync(partPath, destPath);
          } catch (err) {
            return finish(err);
          }
          onProgress({ stage: 'downloading', received, total: total || received, progress: 1 });
          finish(null, destPath);
        });
        res.pipe(outStream);
      });
      currentReq.on('error', err => { if (!canceled) finish(err); });
      currentReq.on('timeout', () => { if (!canceled) { currentReq.destroy(); finish(new Error('Update download timed out.')); } });
    };

    fetchUrl(url, 0);
  });
}

function cancelDownload() {
  if (activeDownload) activeDownload.cancel();
}

function macAppBundlePath(execPath) {
  const m = /^(.+?\.app)\/Contents\/MacOS\//.exec(execPath);
  return m ? m[1] : null;
}

function execFileAsync(bin, args) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr || err.message));
      else resolve(stdout);
    });
  });
}

function buildNsisArgs(execPath = process.execPath, env = process.env) {
  const args = ['/S', '--updated', '--force-run'];
  const dir = path.dirname(String(execPath || '')).toLowerCase();
  const pf = String(env.ProgramFiles || '').toLowerCase();
  const pfx86 = String(env['ProgramFiles(x86)'] || '').toLowerCase();
  const localApp = String(env.LOCALAPPDATA || '').toLowerCase();
  const inDir = base => !!base && (dir === base || dir.startsWith(base + '\\') || dir.startsWith(base + '/'));
  if (inDir(pf) || inDir(pfx86)) args.push('/allusers');
  else if (inDir(localApp)) args.push('/currentuser');
  return args;
}

async function applyDirectUpdate(update, filePath, { app, shell, beforeQuit }) {
  if (update.kind === 'win-nsis') {
    if (beforeQuit) beforeQuit();
    // NSIS built-in flags: /S = silent, --updated = preserve folder/shortcuts, --force-run = relaunch app automatically.
    const child = spawn(filePath, buildNsisArgs(), {
      detached: true, stdio: 'ignore', windowsHide: true,
    });
    child.unref();
    setTimeout(() => app.exit(0), 150);
    return { ok: true, relaunching: true };
  }

  if (update.kind === 'win-portable' && process.env.PORTABLE_EXECUTABLE_FILE) {
    const target = process.env.PORTABLE_EXECUTABLE_FILE;
    const batPath = path.join(os.tmpdir(), `montage-swap-${crypto.randomBytes(4).toString('hex')}.cmd`);
    const pid = process.pid;
    const bat = [
      '@echo off',
      ':wait',
      `tasklist /FI "PID eq ${pid}" 2>nul | find "${pid}" >nul`,
      'if not errorlevel 1 (timeout /t 1 /nobreak >nul & goto wait)',
      `move /Y "${filePath}" "${target}" >nul`,
      `start "" "${target}"`,
      'del "%~f0"',
    ].join('\r\n');
    fs.writeFileSync(batPath, bat, 'utf8');
    if (beforeQuit) beforeQuit();
    const child = spawn('cmd.exe', ['/c', batPath], {
      detached: true, stdio: 'ignore', windowsHide: true,
    });
    child.unref();
    setTimeout(() => app.exit(0), 250);
    return { ok: true, relaunching: true };
  }

  if (update.kind === 'linux-appimage' && process.env.APPIMAGE) {
    const target = process.env.APPIMAGE;
    const staged = target + '.new';
    fs.copyFileSync(filePath, staged);
    fs.chmodSync(staged, 0o755);
    fs.renameSync(staged, target);
    try { fs.unlinkSync(filePath); } catch {}
    if (beforeQuit) beforeQuit();
    app.relaunch({ execPath: target });
    setTimeout(() => app.exit(0), 150);
    return { ok: true, relaunching: true };
  }

  if (update.kind === 'mac-zip') {
    const appBundle = macAppBundlePath(process.execPath);
    if (appBundle) {
      const extractDir = path.join(os.tmpdir(), `montage-extract-${crypto.randomBytes(4).toString('hex')}`);
      fs.mkdirSync(extractDir, { recursive: true });
      await execFileAsync('/usr/bin/ditto', ['-xk', filePath, extractDir]);
      const entries = fs.readdirSync(extractDir);
      const newAppName = entries.find(e => e.endsWith('.app'));
      if (!newAppName) throw new Error('Extracted macOS archive did not contain Montage.app.');
      const newApp = path.join(extractDir, newAppName);
      const shPath = path.join(os.tmpdir(), `montage-swap-${crypto.randomBytes(4).toString('hex')}.sh`);
      const esc = s => `'${String(s).replace(/'/g, "'\\''")}'`;
      const script = [
        '#!/bin/sh',
        `PID=${process.pid}`,
        'while kill -0 "$PID" 2>/dev/null; do sleep 0.2; done',
        `TARGET=${esc(appBundle)}`,
        `NEWAPP=${esc(newApp)}`,
        'BAK="${TARGET}.bak"',
        'rm -rf "$BAK"',
        'if mv "$TARGET" "$BAK" && mv "$NEWAPP" "$TARGET"; then',
        '  rm -rf "$BAK"',
        '  xattr -dr com.apple.quarantine "$TARGET" 2>/dev/null || true',
        '  open -a "$TARGET"',
        'else',
        '  [ -d "$BAK" ] && mv "$BAK" "$TARGET"',
        'fi',
        `rm -rf ${esc(extractDir)} ${esc(filePath)} ${esc(shPath)}`,
      ].join('\n') + '\n';
      fs.writeFileSync(shPath, script, { mode: 0o755 });
      if (beforeQuit) beforeQuit();
      const child = spawn('/bin/sh', [shPath], { detached: true, stdio: 'ignore' });
      child.unref();
      setTimeout(() => app.exit(0), 250);
      return { ok: true, relaunching: true };
    }
  }

  // Fallback (e.g. running from source via `npm start`, or system-managed .deb/.rpm): reveal the downloaded file.
  if (shell) shell.showItemInFolder(filePath);
  return { ok: true, relaunching: false, manual: true, filePath };
}

async function downloadAndInstall(update, { app, shell, onProgress = () => {}, beforeQuit }) {
  if (!update || !update.url || !update.assetName) {
    return { ok: false, error: 'No downloadable release package was found for this platform.' };
  }
  const dir = path.join(os.tmpdir(), 'montage-update', `v${update.latest}`);
  const destPath = path.join(dir, update.assetName);
  try {
    onProgress({ stage: 'downloading', received: 0, total: update.size || 0, progress: 0 });
    await downloadFile(update.url, destPath, {
      expectedSize: update.size || 0,
      userAgent: `Montage/${app.getVersion()}`,
      onProgress,
    });
    onProgress({ stage: 'installing', progress: 1 });
    return await applyDirectUpdate(update, destPath, { app, shell, beforeQuit });
  } catch (err) {
    if (err && err.canceled) return { ok: false, canceled: true };
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
}

module.exports = {
  REPO_SLUG,
  isNewerVersion,
  detectInstallTarget,
  pickAsset,
  buildNsisArgs,
  checkForUpdates,
  downloadFile,
  cancelDownload,
  downloadAndInstall,
};

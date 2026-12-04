const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const fs = require('fs');
const path = require('path');
const ff = require('./electron/ffmpeg');
const updater = require('./electron/updater');
const { createAutomation, wantsAutomation } = require('./electron/automation');

const REPO_SLUG = updater.REPO_SLUG;

if (process.platform === 'win32') app.setAppUserModelId('com.montage.app');

app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
app.commandLine.appendSwitch('disable-http-cache');

const automation = createAutomation({
  app, ff,
  getWindow: () => win,
  quit: discard => {
    if (dirty && !discard) throw new Error('The project has unsaved changes. Save it first, or pass discard_changes: true.');
    dirty = false; // skip the close confirmation
    setTimeout(() => app.quit(), 100);
    return { quitting: true };
  },
});

function enableAutomation() {
  return automation.enable().catch(err => console.error('Montage automation could not start:', err));
}

if (!app.requestSingleInstanceLock({ automation: wantsAutomation() })) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv, _cwd, additionalData) => {
    // A second launch with --automation (e.g. from the MCP server) turns automation on in this instance.
    if (wantsAutomation(argv, additionalData)) enableAutomation();
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
}

const MEDIA_EXT = ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', 'wmv', 'flv', 'mpg', 'mpeg', 'ts', 'mts', '3gp',
  'png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif',
  'mp3', 'wav', 'aac', 'm4a', 'flac', 'ogg', 'opus', 'wma', 'aiff', 'aif'];

let win;
let dirty = false;
let pendingUpdate = null;

async function checkForUpdates() {
  const res = await updater.checkForUpdates({
    currentVersion: app.getVersion(),
    isPackaged: app.isPackaged,
  });
  if (res.status === 'available' && res.update) {
    pendingUpdate = res.update;
    if (win && !win.isDestroyed()) win.webContents.send('app:update', pendingUpdate);
  }
  return res;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1040,
    minHeight: 660,
    backgroundColor: '#0a0a0c',
    title: 'Montage',
    icon: path.join(__dirname, 'build', 'icon.png'),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  Menu.setApplicationMenu(null);
  automation.attachWindow(win);
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  win.once('ready-to-show', () => win.show());

  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i'))) {
      win.webContents.toggleDevTools();
    }
  });

  win.on('close', e => {
    if (!dirty) return;
    const r = dialog.showMessageBoxSync(win, {
      type: 'question',
      buttons: ['Discard changes', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: 'You have unsaved changes.',
      detail: 'Close Montage anyway?',
    });
    if (r === 1) e.preventDefault();
  });
}

app.whenReady().then(() => {
  if (!app.hasSingleInstanceLock()) return;
  if (wantsAutomation()) enableAutomation();
  createWindow();
  setTimeout(checkForUpdates, 2500);
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('will-quit', () => automation.disable());

// ---------- IPC ----------

ipcMain.on('app:dirty', (_e, v) => { dirty = !!v; });
ipcMain.on('app:title', (_e, t) => { if (win) win.setTitle(t); });

ipcMain.handle('dialog:openMedia', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Import media',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Video, image & audio', extensions: MEDIA_EXT }, { name: 'All files', extensions: ['*'] }],
  });
  return r.canceled ? [] : r.filePaths;
});

ipcMain.handle('media:probe', (_e, p) => ff.probe(p));
ipcMain.handle('media:thumbs', (_e, p, duration, count) => ff.thumbs(p, duration, count));
ipcMain.handle('media:peaks', (_e, p) => ff.peaks(p));
ipcMain.handle('media:proxy', (_e, p, hasVideo) => ff.proxy(p, hasVideo));
ipcMain.handle('fs:exists', (_e, p) => fs.existsSync(p));

ipcMain.handle('project:save', async (_e, data, filePath) => {
  if (!filePath) {
    const r = await dialog.showSaveDialog(win, {
      title: 'Save project',
      defaultPath: 'Untitled.montage',
      filters: [{ name: 'Montage project', extensions: ['montage'] }],
    });
    if (r.canceled || !r.filePath) return null;
    filePath = r.filePath;
  }
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
  return filePath;
});

// Read a project by path without a dialog (used by automation).
ipcMain.handle('project:read', (_e, filePath) => {
  if (typeof filePath !== 'string' || !/\.montage$/i.test(filePath)) throw new Error('Not a .montage project file');
  return { filePath, data: JSON.parse(fs.readFileSync(filePath, 'utf8')) };
});

ipcMain.handle('project:open', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Open project',
    properties: ['openFile'],
    filters: [{ name: 'Montage project', extensions: ['montage'] }],
  });
  if (r.canceled || !r.filePaths.length) return null;
  const filePath = r.filePaths[0];
  return { filePath, data: JSON.parse(fs.readFileSync(filePath, 'utf8')) };
});

ipcMain.handle('export:choosePath', async (_e, defaultName, ext, label) => {
  const r = await dialog.showSaveDialog(win, {
    title: 'Export',
    defaultPath: defaultName,
    filters: [{ name: label, extensions: [ext] }],
  });
  return r.canceled ? null : r.filePath;
});

ipcMain.handle('export:start', (e, plan, outPath) => {
  if (ff.isExporting()) return { ok: false, error: 'Another export is already running.' };
  return ff.runExport(plan, outPath, p => { if (!e.sender.isDestroyed()) e.sender.send('export:progress', p); });
});
ipcMain.handle('export:cancel', () => ff.cancelExport());
ipcMain.handle('shell:showItem', (_e, p) => shell.showItemInFolder(p));
ipcMain.handle('app:getUpdate', () => pendingUpdate);
ipcMain.handle('app:checkUpdate', () => checkForUpdates());
ipcMain.handle('app:installUpdate', e => updater.downloadAndInstall(pendingUpdate, {
  app,
  shell,
  onProgress: p => { if (!e.sender.isDestroyed()) e.sender.send('app:updateProgress', p); },
  beforeQuit: () => { dirty = false; automation.disable(); },
}));
ipcMain.handle('app:cancelUpdate', () => updater.cancelDownload());
ipcMain.handle('app:version', () => app.getVersion());
ipcMain.handle('shell:openExternal', (_e, url) => {
  if (typeof url === 'string' && url.startsWith(`https://github.com/${REPO_SLUG}`)) {
    return shell.openExternal(url);
  }
});

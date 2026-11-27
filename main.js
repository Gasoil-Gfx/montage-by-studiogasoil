const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const fs = require('fs');
const path = require('path');
const ff = require('./electron/ffmpeg');

const MEDIA_EXT = ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', 'wmv', 'flv', 'mpg', 'mpeg', 'ts', 'mts', '3gp',
  'mp3', 'wav', 'aac', 'm4a', 'flac', 'ogg', 'opus', 'wma', 'aiff', 'aif'];

let win;
let dirty = false;

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1040,
    minHeight: 660,
    backgroundColor: '#0f1014',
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
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

// ---------- IPC ----------

ipcMain.on('app:dirty', (_e, v) => { dirty = !!v; });
ipcMain.on('app:title', (_e, t) => { if (win) win.setTitle(t); });

ipcMain.handle('dialog:openMedia', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Import media',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Video & audio', extensions: MEDIA_EXT }, { name: 'All files', extensions: ['*'] }],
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

ipcMain.handle('export:start', (e, plan, outPath) =>
  ff.runExport(plan, outPath, p => { if (!e.sender.isDestroyed()) e.sender.send('export:progress', p); }));
ipcMain.handle('export:cancel', () => ff.cancelExport());
ipcMain.handle('shell:showItem', (_e, p) => shell.showItemInFolder(p));

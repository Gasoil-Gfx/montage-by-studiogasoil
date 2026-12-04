const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  openMedia: () => ipcRenderer.invoke('dialog:openMedia'),
  probe: p => ipcRenderer.invoke('media:probe', p),
  thumbs: (p, duration, count) => ipcRenderer.invoke('media:thumbs', p, duration, count),
  peaks: p => ipcRenderer.invoke('media:peaks', p),
  proxy: (p, hasVideo) => ipcRenderer.invoke('media:proxy', p, hasVideo),
  exists: p => ipcRenderer.invoke('fs:exists', p),
  saveProject: (data, filePath) => ipcRenderer.invoke('project:save', data, filePath),
  openProject: () => ipcRenderer.invoke('project:open'),
  chooseExportPath: (name, ext, label) => ipcRenderer.invoke('export:choosePath', name, ext, label),
  exportStart: (plan, outPath) => ipcRenderer.invoke('export:start', plan, outPath),
  exportCancel: () => ipcRenderer.invoke('export:cancel'),
  onExportProgress: cb => {
    const h = (_e, v) => cb(v);
    ipcRenderer.on('export:progress', h);
    return () => ipcRenderer.removeListener('export:progress', h);
  },
  showItem: p => ipcRenderer.invoke('shell:showItem', p),
  openExternal: url => ipcRenderer.invoke('shell:openExternal', url),
  getUpdate: () => ipcRenderer.invoke('app:getUpdate'),
  checkUpdate: () => ipcRenderer.invoke('app:checkUpdate'),
  installUpdate: () => ipcRenderer.invoke('app:installUpdate'),
  cancelUpdate: () => ipcRenderer.invoke('app:cancelUpdate'),
  getVersion: () => ipcRenderer.invoke('app:version'),
  onUpdate: cb => {
    const h = (_e, v) => cb(v);
    ipcRenderer.on('app:update', h);
    return () => ipcRenderer.removeListener('app:update', h);
  },
  onUpdateProgress: cb => {
    const h = (_e, v) => cb(v);
    ipcRenderer.on('app:updateProgress', h);
    return () => ipcRenderer.removeListener('app:updateProgress', h);
  },
  setDirty: v => ipcRenderer.send('app:dirty', v),
  setTitle: t => ipcRenderer.send('app:title', t),
  pathForFile: f => webUtils.getPathForFile(f),
  readProject: filePath => ipcRenderer.invoke('project:read', filePath),

  // Automation bridge (electron/automation.js <-> src/js/automation.js). Inert unless automation is enabled.
  onAutomationCall: cb => {
    const h = (_e, msg) => cb(msg);
    ipcRenderer.on('automation:call', h);
    return () => ipcRenderer.removeListener('automation:call', h);
  },
  automationReply: (id, payload) => ipcRenderer.send('automation:reply', id, payload),
  automationReady: () => ipcRenderer.send('automation:ready'),
});

// Gives the injected overlay bar (buttons, slider, dragging) a narrow way to talk to the app.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('duneOverlay', {
  setOpacity: (value) => ipcRenderer.send('overlay:set-opacity', Number(value)),
  toggleLock: () => ipcRenderer.send('overlay:toggle-lock'),
  toggleShade: () => ipcRenderer.send('overlay:toggle-shade'),
  toggleFit: () => ipcRenderer.send('overlay:toggle-fit'),
  dragStart: () => ipcRenderer.send('overlay:drag-start'),
  dragEnd: () => ipcRenderer.send('overlay:drag-end'),
  switchMap: () => ipcRenderer.send('overlay:switch-map'),
  close: () => ipcRenderer.send('overlay:close'),
});

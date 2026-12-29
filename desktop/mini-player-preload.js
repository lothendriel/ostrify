// The only bridge in the app belongs to the shell's own mini-player window.
// It exposes three small operations to the local page, and nothing to the
// remote site, which is loaded without a preload.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('miniPlayer', {
  onState(callback) {
    ipcRenderer.on('player-state', (_event, state) => callback(state));
  },
  onMode(callback) {
    ipcRenderer.on('mini-player-mode', (_event, mode) => callback(mode));
  },
  command(payload) {
    ipcRenderer.send('mini-player-command', payload);
  },
});

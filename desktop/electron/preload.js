// Sandbox-safe preload bridge for the VeloTrace desktop shell.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('velotraceDesktop', {
  hasVeloCutInstalled: () => ipcRenderer.invoke('velocut:is-installed'),
  openVeloCut: (peerPath) => ipcRenderer.invoke('velocut:open', peerPath),
  hasVeloRealmInstalled: () => ipcRenderer.invoke('velorealm:is-installed'),
  openVeloRealm: (activityId) => ipcRenderer.invoke('velorealm:open', activityId),
})

/** The one thing the web page may tell the desktop app: whether a call is ringing. */
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('beverlyDesktop', {
  ringing: (from) => ipcRenderer.send('call:ringing', typeof from === 'string' ? from.slice(0, 80) : null),
})

/**
 * Beverly Call desktop: the live web app in its own window, which comes to the front of everything while a call rings,
 * stays in the system tray when closed, and starts with Windows.
 */
const { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, session, shell, dialog } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { APP_URL, trusted } = require('./origins')

// Overrides for testing only; an installed app always loads the live site.
const testUrl = app.isPackaged ? undefined : process.env.BEVERLY_URL
const url = testUrl || APP_URL
const icon = path.join(__dirname, 'build', 'icon.png')
const ALLOWED_PERMISSIONS = ['media', 'notifications', 'speaker-selection', 'clipboard-sanitized-write', 'fullscreen']

let win = null
let tray = null
let quitting = false
let ringing = false

// The ringtone must play even if nobody has clicked in the window since it started.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
app.setAppUserModelId('com.acoblighting.beverlycall')

function show() {
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

/** While ringing: on top of every window, including full-screen ones. Windows may refuse to move the keyboard there, so the taskbar flashes too. */
function setRinging(from) {
  if (!win) return
  const now = !!from
  if (now === ringing) return
  ringing = now
  if (now) {
    win.setAlwaysOnTop(true, 'screen-saver')
    show()
    win.moveTop()
    win.flashFrame(true)
  } else {
    win.setAlwaysOnTop(false)
    win.flashFrame(false)
  }
  if (process.env.BEVERLY_SMOKE) console.log(`SMOKE ringing=${now} visible=${win.isVisible()} onTop=${win.isAlwaysOnTop()}`)
}

function createWindow(hidden) {
  win = new BrowserWindow({
    width: 1200, height: 800, minWidth: 380, minHeight: 600, show: false, icon, autoHideMenuBar: true, title: 'Beverly Call',
    // backgroundThrottling off: a hidden window must keep telling the server the agent is there, or calls stop coming.
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  })
  win.once('ready-to-show', () => { if (!hidden) win.show() })
  // Closing hides to the tray, so calls still ring. Quit is in the tray menu.
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide() } })
  win.webContents.setWindowOpenHandler(({ url: to }) => { if (/^https:/.test(to)) void shell.openExternal(to); return { action: 'deny' } })
  win.webContents.on('will-navigate', (e, to) => { if (!trusted(to, testUrl)) { e.preventDefault(); if (/^https:/.test(to)) void shell.openExternal(to) } })
  // The page asks before closing during a call. Without an answer here, Quit would silently do nothing.
  win.webContents.on('will-prevent-unload', (e) => {
    const leave = dialog.showMessageBoxSync(win, { type: 'warning', buttons: ['Stay', 'Quit anyway'], defaultId: 0, cancelId: 0, message: 'You are on a call. Quitting will cut it off.' }) === 1
    if (leave) e.preventDefault()
    else quitting = false
  })
  win.webContents.on('did-fail-load', (_e, code, _d, _u, isMainFrame) => {
    if (!isMainFrame || code === -3) return   // -3: replaced by another load
    void win.loadFile(path.join(__dirname, 'offline.html'))
    setTimeout(() => { if (win && !win.isDestroyed()) void win.loadURL(url).catch(() => undefined) }, 10_000)
  })
  win.webContents.on('render-process-gone', () => { setRinging(null); void win.loadURL(url).catch(() => undefined) })
  win.webContents.on('did-start-navigation', (e) => { if (e.isMainFrame && !e.isSameDocument) setRinging(null) })
  void win.loadURL(url).catch(() => undefined)
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(icon).resize({ width: 16, height: 16 }))
  tray.setToolTip('Beverly Call')
  const menu = () => Menu.buildFromTemplate([
    { label: 'Open Beverly Call', click: show },
    { label: 'Start with Windows', type: 'checkbox', checked: app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin, enabled: app.isPackaged,
      click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked, args: ['--hidden'] }) },
    { type: 'separator' },
    { label: 'Quit (calls will stop ringing)', click: () => { quitting = true; app.quit() } },
  ])
  tray.setContextMenu(menu())
  tray.on('click', show)
}

/** Start with Windows is switched on once, at first run; after that the agent's choice in the tray menu stands. */
function startWithWindowsOnce() {
  if (!app.isPackaged) return
  const marker = path.join(app.getPath('userData'), 'login-item-set')
  if (fs.existsSync(marker)) return
  app.setLoginItemSettings({ openAtLogin: true, args: ['--hidden'] })
  fs.writeFileSync(marker, '1')
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', show)
  app.on('before-quit', () => { quitting = true })
  app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((wc, permission, done, details) => done(ALLOWED_PERMISSIONS.includes(permission) && trusted(details.requestingUrl || wc.getURL(), testUrl)))
    session.defaultSession.setPermissionCheckHandler((_wc, permission, origin) => ALLOWED_PERMISSIONS.includes(permission) && trusted(origin, testUrl))
    ipcMain.on('call:ringing', (e, from) => { if (trusted(e.senderFrame?.url, testUrl)) setRinging(from) })
    startWithWindowsOnce()
    createWindow(process.argv.includes('--hidden'))
    createTray()
  })
}

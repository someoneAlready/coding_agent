import { app, BrowserWindow, Menu, shell, nativeTheme, nativeImage } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { IPC } from '@shared/ipc'
import { bridgeSessionEvents, disposeEventBus, getRuntime, initRuntime, registerIpc, refreshBridge } from './ipc'
import { loadSettings, saveSettings } from './settings'

const __dirname = fileURLToPath(new URL('.', import.meta.url))

let mainWindow: BrowserWindow | null = null

/**
 * A minimal menu bar. Without one macOS shows only "Electron" and there is no
 * ⌘, or ⌘C/⌘V. Settings opens the in-app panel rather than a separate window.
 */
function buildMenu(): void {
  const isDev = Boolean(process.env.ELECTRON_RENDERER_URL)
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        {
          label: 'Settings…',
          accelerator: 'CmdOrCtrl+,',
          click: () => mainWindow?.webContents.send(IPC.openSettings)
        },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        ...(isDev
          ? ([{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }] as const)
          : []),
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    { role: 'windowMenu' }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

/**
 * In a packaged build the .icns is applied by the bundle. During `npm run dev`
 * Electron shows its default icon, so load ours from build/ explicitly.
 */
function appIcon(): Electron.NativeImage | undefined {
  const candidates = [
    join(__dirname, '../../build/icon.png'),
    join(process.resourcesPath ?? '', 'icon.png'),
    join(__dirname, '../../resources/icon.png')
  ]
  for (const path of candidates) {
    if (!path || !existsSync(path)) continue
    const image = nativeImage.createFromPath(path)
    if (!image.isEmpty()) return image
  }
  return undefined
}

function createWindow(): void {
  const icon = appIcon()
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    show: false,
    titleBarStyle: 'hiddenInset',
    ...(icon ? { icon } : {}),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#111113' : '#ffffff',
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: true
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow?.show()
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(async () => {
  if (process.platform === 'darwin' && app.dock) {
    const icon = appIcon()
    if (icon) app.dock.setIcon(icon)
  }

  registerIpc(() => mainWindow)
  buildMenu()
  bridgeSessionEvents(() => mainWindow)

  const settings = loadSettings()
  nativeTheme.themeSource = settings.theme

  createWindow()

  // Resolve the claude binary after the window paints so startup stays snappy.
  await initRuntime()
  refreshBridge()
  const runtime = getRuntime()
  if (runtime.binary && runtime.binary.version) {
    saveSettings({ claudeBinary: runtime.binary.path })
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  getRuntime().manager?.disposeAll()
  disposeEventBus()
})

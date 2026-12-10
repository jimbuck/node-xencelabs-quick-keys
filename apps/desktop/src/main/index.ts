import { app, BrowserWindow, ipcMain, Menu, nativeImage, nativeTheme, shell, Tray } from 'electron'
import { renameSync } from 'fs'
import { join } from 'path'
import { ActionRunner } from './actions'
import { getStartAtLogin, setStartAtLogin } from './autostart'
import { emptyConfig } from './config/load'
import { ConfigStore } from './config/store'
import { DeviceService } from './device'
import { Engine, errorText } from './engine/engine'
import { createPlatform } from './platform'

const WINDOW_POLL_MS = 250

if (!app.requestSingleInstanceLock()) {
	app.quit()
} else {
	app.on('second-instance', () => showStatusWindow())
	app.whenReady().then(main).catch((e) => {
		console.error(e)
		app.quit()
	})
}

// Keep running in the tray when the status window closes
app.on('window-all-closed', () => undefined)

let engine: Engine
let store: ConfigStore
let devices: DeviceService
let tray: Tray | null = null
let statusWindow: BrowserWindow | null = null
let quitting = false

function resource(...parts: string[]): string {
	return join(app.getAppPath(), 'resources', ...parts)
}

function main(): void {
	if (process.platform === 'win32') app.setAppUserModelId('dev.quickkeys.desktop')

	store = new ConfigStore(join(app.getPath('userData'), 'config.yaml'), resource('default-config.yaml'))
	const initial = store.load()
	const platform = createPlatform()

	engine = new Engine(initial.ok ? initial.config : emptyConfig(), {
		sink: new ActionRunner(platform.input, shell),
		ownPid: process.pid,
	})
	if (initial.ok) engine.setConfig(initial.config, store.path)
	else engine.setConfigErrors(initial.errors, store.path)
	engine.setPlatformInfo({ input: platform.input.name, window: platform.window.name, warnings: platform.warnings })

	store.watch(reloadConfig, (msg) => engine.log(msg))

	// Follow the focused window
	let windowError = ''
	setInterval(() => {
		try {
			engine.setContext(platform.window.getActive())
			windowError = ''
		} catch (e) {
			const msg = errorText(e)
			if (msg !== windowError) engine.log(`Window detection failed: ${msg}`)
			windowError = msg
		}
	}, WINDOW_POLL_MS)

	devices = new DeviceService(engine)
	devices.start()

	setupIpc()
	setupTray()

	const hidden = process.argv.includes('--hidden')
	if (!hidden && (store.createdFresh || !initial.ok || !tray)) showStatusWindow()

	app.on('before-quit', (e) => {
		if (quitting) return
		quitting = true
		e.preventDefault()
		store.close()
		// Release held keys through the input backend before closing it
		devices
			.stop()
			.catch(() => undefined)
			.finally(() => {
				platform.input.close?.()
				app.exit(0)
			})
	})
}

function reloadConfig(): void {
	const res = store.load()
	if (res.ok) engine.setConfig(res.config, store.path)
	else engine.setConfigErrors(res.errors, store.path)
}

/* --------------------------------------------------------------- status UI */

function showStatusWindow(): void {
	if (statusWindow) {
		if (statusWindow.isMinimized()) statusWindow.restore()
		statusWindow.show()
		statusWindow.focus()
		return
	}
	statusWindow = new BrowserWindow({
		width: 1040,
		height: 780,
		minWidth: 760,
		minHeight: 560,
		title: 'QuickKeys Desktop',
		// Match the page background so the window never flashes white while loading
		backgroundColor: nativeTheme.shouldUseDarkColors ? '#0d0e11' : '#f2f3f5',
		icon: resource('icon.png'),
		autoHideMenuBar: true,
		show: false,
		webPreferences: {
			preload: join(__dirname, '../preload/index.js'),
			contextIsolation: true,
			sandbox: true,
			nodeIntegration: false,
		},
	})
	statusWindow.setMenu(null)
	statusWindow.once('ready-to-show', () => statusWindow?.show())
	statusWindow.on('closed', () => {
		statusWindow = null
	})
	// Open links in the real browser, never inside the app
	statusWindow.webContents.setWindowOpenHandler(({ url }) => {
		if (/^https?:/.test(url)) void shell.openExternal(url)
		return { action: 'deny' }
	})
	void statusWindow.loadFile(join(__dirname, '../renderer/index.html'))
}

function setupIpc(): void {
	ipcMain.handle('state:get', () => engine.getState())
	ipcMain.handle('config:open', async () => {
		const err = await shell.openPath(store.path)
		if (err) engine.log(`Could not open the config: ${err}`)
	})
	ipcMain.handle('config:folder', () => shell.showItemInFolder(store.path))
	ipcMain.handle('config:reload', () => reloadConfig())
	ipcMain.handle('config:reset', () => {
		const backup = `${store.path}.${new Date().toISOString().replace(/[:.]/g, '-')}.bak`
		try {
			renameSync(store.path, backup)
			engine.log(`Old config saved as ${backup}`)
		} catch (e) {
			// Only a missing file is fine; otherwise never overwrite the config without its backup
			if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
				engine.log(`Reset cancelled: could not back up the current config (${errorText(e)})`)
				return
			}
		}
		store.reset()
		reloadConfig()
	})
	ipcMain.handle('pin:toggle', () => engine.togglePin())
	ipcMain.handle('page:select', (_e, index: unknown) => {
		if (typeof index === 'number') engine.selectPage(index)
	})
	ipcMain.handle('wheel:select', (_e, index: unknown) => {
		if (typeof index === 'number') engine.selectWheelMode(index)
	})

	// Push state to the status window, at most every 50ms
	let pending: NodeJS.Timeout | null = null
	engine.on('state', () => {
		if (pending || !statusWindow) return
		pending = setTimeout(() => {
			pending = null
			statusWindow?.webContents.send('state', engine.getState())
		}, 50)
	})
}

/* -------------------------------------------------------------------- tray */

function setupTray(): void {
	try {
		const icon = nativeImage.createFromPath(resource(process.platform === 'win32' ? 'tray.png' : 'tray@2x.png'))
		tray = new Tray(icon.isEmpty() ? nativeImage.createFromPath(resource('icon.png')).resize({ width: 16 }) : icon)
	} catch (e) {
		engine.log(`No system tray available: ${errorText(e)}`)
		tray = null
		return
	}
	tray.setToolTip('QuickKeys Desktop')
	tray.on('click', () => showStatusWindow())

	let lastSummary = ''
	let pending: NodeJS.Timeout | null = null
	const rebuild = () => {
		const s = engine.getState()
		const device = s.device.connected
			? `Quick Keys connected${s.device.battery !== null ? ` (${s.device.battery}%)` : ''}`
			: 'Quick Keys not found'
		const p = s.profile
		const profile = `${p.name}: page ${p.page + 1}/${p.pageCount}, wheel ${p.wheelMode}`
		const startAtLogin = getStartAtLogin()
		const summary = `${device}|${profile}|${p.pinned}|${startAtLogin}|${s.config.errors.length}`
		if (summary === lastSummary) return
		lastSummary = summary
		tray?.setToolTip(`QuickKeys Desktop\n${device}\n${profile}`)
		tray?.setContextMenu(
			Menu.buildFromTemplate([
				{ label: device, enabled: false },
				{ label: profile, enabled: false },
				...(s.config.errors.length
					? [{ label: `Config has ${s.config.errors.length} error(s)`, click: () => showStatusWindow() }]
					: []),
				{ type: 'separator' },
				{ label: 'Pin current profile', type: 'checkbox', checked: p.pinned, click: () => engine.togglePin() },
				{ label: 'Show status window', click: () => showStatusWindow() },
				{ label: 'Edit config', click: () => void shell.openPath(store.path) },
				{ label: 'Open config folder', click: () => shell.showItemInFolder(store.path) },
				{ label: 'Reload config', click: () => reloadConfig() },
				{ type: 'separator' },
				{
					label: 'Start at login',
					type: 'checkbox',
					checked: startAtLogin,
					click: (item) => {
						try {
							setStartAtLogin(item.checked)
						} catch (e) {
							engine.log(`Could not change start at login: ${errorText(e)}`)
						}
						lastSummary = ''
						rebuild()
					},
				},
				{ label: 'Quit', click: () => app.quit() },
			])
		)
	}
	rebuild()
	engine.on('state', () => {
		if (pending) return
		pending = setTimeout(() => {
			pending = null
			rebuild()
		}, 300)
	})
}

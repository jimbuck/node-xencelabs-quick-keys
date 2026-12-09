import { app } from 'electron'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'

/** Start-at-login. Electron handles Windows/macOS; Linux uses an XDG autostart entry. */

function linuxEntryPath(): string {
	const configHome = process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
	return join(configHome, 'autostart', 'quickkeys-desktop.desktop')
}

function linuxExec(): string {
	// AppImages run from a temp mount; APPIMAGE points at the real file
	const exe = process.env.APPIMAGE || process.execPath
	const args = app.isPackaged ? '' : ` "${app.getAppPath()}"`
	return `"${exe}"${args} --hidden`
}

export function getStartAtLogin(): boolean {
	if (process.platform === 'linux') return existsSync(linuxEntryPath())
	return app.getLoginItemSettings().openAtLogin
}

export function setStartAtLogin(enabled: boolean): void {
	if (process.platform === 'linux') {
		const path = linuxEntryPath()
		if (enabled) {
			mkdirSync(join(path, '..'), { recursive: true })
			writeFileSync(
				path,
				[
					'[Desktop Entry]',
					'Type=Application',
					'Name=QuickKeys Desktop',
					`Exec=${linuxExec()}`,
					'X-GNOME-Autostart-enabled=true',
					'',
				].join('\n')
			)
		} else {
			rmSync(path, { force: true })
		}
		return
	}
	app.setLoginItemSettings({ openAtLogin: enabled, args: ['--hidden'] })
}

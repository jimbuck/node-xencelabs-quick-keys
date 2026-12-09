import { app } from 'electron'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'

/** Start-at-login. Electron handles Windows/macOS; Linux uses an XDG autostart entry. */

function linuxEntryPath(): string {
	const configHome = process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
	return join(configHome, 'autostart', 'quickkeys-desktop.desktop')
}

/** Quote one argument for a desktop entry Exec line (Desktop Entry spec, "The Exec key") */
function execArg(arg: string): string {
	const quoted = `"${arg.replace(/[\\"`$]/g, (c) => `\\${c}`)}"`
	// The whole value is also a string value, where a backslash must be doubled; % is a field code
	return quoted.replace(/\\/g, '\\\\').replace(/%/g, '%%')
}

function linuxExec(): string {
	// AppImages run from a temp mount; APPIMAGE points at the real file
	const exe = process.env.APPIMAGE || process.execPath
	const args = app.isPackaged ? [] : [app.getAppPath()]
	return [exe, ...args].map(execArg).join(' ') + ' --hidden'
}

/** Windows keys login items by path and args, so the getter must use the same ones as the setter */
function loginItem(): { path: string; args: string[] } {
	// The portable build unpacks to a temp folder; this is the .exe the user actually has
	return { path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, args: ['--hidden'] }
}

export function getStartAtLogin(): boolean {
	if (process.platform === 'linux') return existsSync(linuxEntryPath())
	return app.getLoginItemSettings(loginItem()).openAtLogin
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
	app.setLoginItemSettings({ openAtLogin: enabled, ...loginItem() })
}

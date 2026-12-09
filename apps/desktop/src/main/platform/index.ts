import type { KeyDef } from '../engine/keys'
import type { InputBackend, Platform, WindowWatcher } from './types'

class NullInput implements InputBackend {
	constructor(readonly name: string) {}
	tap(_keys: KeyDef[]): void {
		throw new Error('No input backend on this platform')
	}
	keyDown(): void {
		throw new Error('No input backend on this platform')
	}
	keyUp(): void {
		throw new Error('No input backend on this platform')
	}
	typeText(): void {
		throw new Error('No input backend on this platform')
	}
	scroll(): void {
		throw new Error('No input backend on this platform')
	}
}

class NullWindowWatcher implements WindowWatcher {
	constructor(readonly name: string) {}
	getActive() {
		return null
	}
}

function errorText(e: unknown): string {
	return e instanceof Error ? e.message : String(e)
}

/**
 * Pick input/window backends for this OS. Never throws: anything unavailable is
 * replaced by a null backend plus a warning shown in the status window.
 */
export function createPlatform(): Platform {
	const warnings: string[] = []

	if (process.platform === 'win32') {
		// Loaded lazily so koffi never tries user32.dll elsewhere
		// eslint-disable-next-line @typescript-eslint/no-var-requires
		const { Win32Input, Win32WindowWatcher } = require('./win32') as typeof import('./win32')
		let input: InputBackend
		let window: WindowWatcher
		try {
			input = new Win32Input()
		} catch (e) {
			warnings.push(`Input unavailable: ${errorText(e)}`)
			input = new NullInput('none')
		}
		try {
			window = new Win32WindowWatcher()
		} catch (e) {
			warnings.push(`Window detection unavailable: ${errorText(e)}`)
			window = new NullWindowWatcher('none')
		}
		return { input, window, warnings }
	}

	if (process.platform === 'linux') {
		// eslint-disable-next-line @typescript-eslint/no-var-requires
		const { X11Connection, X11Input, X11WindowWatcher } = require('./x11') as typeof import('./x11')
		// eslint-disable-next-line @typescript-eslint/no-var-requires
		const { hasYdotool, YdotoolInput } = require('./ydotool') as typeof import('./ydotool')

		const wayland = process.env.XDG_SESSION_TYPE === 'wayland' || !!process.env.WAYLAND_DISPLAY
		let conn: InstanceType<typeof X11Connection> | null = null
		if (process.env.DISPLAY) {
			try {
				conn = new X11Connection()
			} catch (e) {
				warnings.push(`Could not connect to X11: ${errorText(e)}`)
			}
		}

		let input: InputBackend = new NullInput('none')
		if (wayland && hasYdotool()) {
			input = new YdotoolInput()
		} else if (conn) {
			try {
				input = new X11Input(conn)
			} catch (e) {
				warnings.push(`X11 input unavailable: ${errorText(e)}`)
			}
		}
		if (wayland) {
			if (input instanceof YdotoolInput) {
				warnings.push('Wayland: sending input through ydotool (experimental). ydotoold must be running.')
			} else if (input instanceof NullInput) {
				warnings.push('Wayland: no input backend. Install ydotool (with ydotoold running) so keys do something.')
			} else {
				warnings.push(
					'Wayland: key presses only reach XWayland apps. Install ydotool (with ydotoold running) to reach every app.'
				)
			}
			if (conn) {
				warnings.push(
					'Wayland: only XWayland windows are detected. Focusing a native Wayland app keeps the last detected profile.'
				)
			}
		}

		const window: WindowWatcher = conn ? new X11WindowWatcher(conn) : new NullWindowWatcher('none')
		if (!conn) warnings.push('No X11 display: per-app profiles are disabled; the fallback profile is always used.')
		return { input, window, warnings }
	}

	warnings.push(`${process.platform} is not supported yet: the device shows labels but keys do nothing.`)
	return { input: new NullInput('none'), window: new NullWindowWatcher('none'), warnings }
}

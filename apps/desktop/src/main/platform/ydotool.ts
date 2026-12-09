/**
 * Experimental Wayland input via the `ydotool` CLI (needs the ydotoold daemon running,
 * and access to /dev/uinput). Works on any compositor because it injects at the kernel level.
 *
 * Commands run asynchronously so they never block the Electron main thread.
 */
import { execFile, execFileSync } from 'child_process'
import type { KeyDef } from '../engine/keys'
import type { InputBackend } from './types'

const BASE_TIMEOUT_MS = 3000
/** ydotool types roughly one character every 20-40 ms by default; allow generous headroom */
const PER_CHAR_MS = 60

export function hasYdotool(): boolean {
	try {
		execFileSync('ydotool', ['help'], { stdio: 'ignore', timeout: 2000 })
		return true
	} catch (e) {
		// `ydotool help` exits non-zero on some versions; ENOENT means it is missing
		return (e as NodeJS.ErrnoException).code !== 'ENOENT'
	}
}

export class YdotoolInput implements InputBackend {
	readonly name = 'ydotool (Wayland, experimental)'

	private run(args: string[], timeout = BASE_TIMEOUT_MS): Promise<void> {
		return new Promise((resolve, reject) => {
			execFile('ydotool', args, { timeout }, (err, _stdout, stderr) => {
				if (err) {
					// Never retried: part of the input may already have been sent
					const detail = String(stderr || '').trim() || err.message
					reject(new Error(`ydotool ${args[0]} failed: ${detail}`))
				} else {
					resolve()
				}
			})
		})
	}

	tap(keys: KeyDef[]): Promise<void> {
		return this.run([
			'key',
			...keys.map((k) => `${k.evdev}:1`),
			...[...keys].reverse().map((k) => `${k.evdev}:0`),
		])
	}

	keyDown(key: KeyDef): Promise<void> {
		return this.run(['key', `${key.evdev}:1`])
	}

	keyUp(key: KeyDef): Promise<void> {
		return this.run(['key', `${key.evdev}:0`])
	}

	typeText(text: string): Promise<void> {
		// --escape=0: the text is already decoded by YAML, so "C:\temp" must stay literal
		return this.run(['type', '--escape=0', '--', text], BASE_TIMEOUT_MS + text.length * PER_CHAR_MS)
	}

	scroll(dx: number, dy: number): Promise<void> {
		// REL_WHEEL is positive for up, so flip dy
		return this.run(['mousemove', '--wheel', '-x', String(Math.round(dx)), '-y', String(Math.round(-dy))])
	}
}

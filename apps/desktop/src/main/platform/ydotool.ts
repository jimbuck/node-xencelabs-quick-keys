/**
 * Experimental Wayland input via the `ydotool` CLI (needs the ydotoold daemon running,
 * and access to /dev/uinput). Works on any compositor because it injects at the kernel level.
 */
import { execFileSync } from 'child_process'
import type { KeyDef } from '../engine/keys'
import type { InputBackend } from './types'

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

	private run(args: string[]): void {
		execFileSync('ydotool', args, { stdio: 'ignore', timeout: 2000 })
	}

	tap(keys: KeyDef[]): void {
		this.run([
			'key',
			...keys.map((k) => `${k.evdev}:1`),
			...[...keys].reverse().map((k) => `${k.evdev}:0`),
		])
	}

	keyDown(key: KeyDef): void {
		this.run(['key', `${key.evdev}:1`])
	}

	keyUp(key: KeyDef): void {
		this.run(['key', `${key.evdev}:0`])
	}

	typeText(text: string): void {
		this.run(['type', '--', text])
	}

	scroll(dx: number, dy: number): void {
		// REL_WHEEL is positive for up, so flip dy
		this.run(['mousemove', '--wheel', '-x', String(Math.round(dx)), '-y', String(Math.round(-dy))])
	}
}

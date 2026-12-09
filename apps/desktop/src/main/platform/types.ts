import type { WindowContext } from '../../shared/types'
import type { KeyDef } from '../engine/keys'

/**
 * Synthesizes keyboard and mouse wheel input at the OS level.
 * Methods may complete synchronously (FFI backends) or return a promise (CLI backends).
 */
export interface InputBackend {
	readonly name: string
	/** Press keys in order, then release in reverse, as one atomic batch where possible */
	tap(keys: KeyDef[]): void | Promise<void>
	keyDown(key: KeyDef): void | Promise<void>
	keyUp(key: KeyDef): void | Promise<void>
	typeText(text: string): void | Promise<void>
	/** Scroll by wheel notches. +dy = down, +dx = right. Fractions are allowed where supported */
	scroll(dx: number, dy: number): void | Promise<void>
	close?(): void
}

/** Reports which window has focus */
export interface WindowWatcher {
	readonly name: string
	getActive(): WindowContext | null
	close?(): void
}

export interface Platform {
	input: InputBackend
	window: WindowWatcher
	warnings: string[]
}

import { spawn } from 'child_process'
import { isAbsolute } from 'path'
import type { ExternalAction } from './config/schema'
import type { ActionSink, HoldAction } from './engine/engine'
import { KeyDef, mustParseCombo } from './engine/keys'
import type { InputBackend } from './platform/types'

export interface ShellLike {
	openExternal(url: string): Promise<void>
	/** Resolves to an error message, or '' on success (Electron's shell.openPath contract) */
	openPath(path: string): Promise<string>
}

const SEQUENCE_GAP_MS = 15

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Turns engine actions into OS input, launched programs and opened URLs */
export class ActionRunner implements ActionSink {
	/**
	 * OS keys currently held by `hold` bindings, with how many bindings hold each.
	 * A key is only released when the last binding holding it lets go, and taps
	 * never press or release a key that a binding is holding.
	 */
	private readonly held = new Map<string, number>()
	private readonly heldKeys = new Map<string, KeyDef>()
	/** Successful presses per hold action, so a release only undoes what its press did */
	private readonly holds = new Map<HoldAction, KeyDef[][]>()
	/**
	 * Keys nothing holds anymore but whose release failed, so the OS may still see them
	 * down (Windows blocks input while an elevated window has focus, for example).
	 * They are released again before the next action and on shutdown.
	 */
	private readonly stuck = new Map<string, KeyDef>()

	constructor(private readonly input: InputBackend, private readonly shell: ShellLike) {}

	private async releaseStuck(): Promise<void> {
		for (const [name, key] of [...this.stuck]) {
			try {
				await this.input.keyUp(key)
				this.stuck.delete(name)
			} catch {
				// Still blocked; keep it for the next attempt
			}
		}
	}

	async run(action: ExternalAction): Promise<void> {
		if (this.stuck.size) await this.releaseStuck()
		switch (action.type) {
			case 'keys': {
				const combos = Array.isArray(action.combo) ? action.combo : [action.combo]
				for (let i = 0; i < combos.length; i++) {
					if (i > 0) await sleep(SEQUENCE_GAP_MS)
					await this.tap(mustParseCombo(combos[i]))
				}
				return
			}
			case 'hold':
				// A hold action run as a one-shot (e.g. inside `multi`) is just a tap
				return this.tap(mustParseCombo(action.keys))
			case 'text':
				return this.input.typeText(action.text)
			case 'scroll': {
				const { direction, amount } = action
				if (direction === 'up') return this.input.scroll(0, -amount)
				if (direction === 'down') return this.input.scroll(0, amount)
				if (direction === 'left') return this.input.scroll(-amount, 0)
				return this.input.scroll(amount, 0)
			}
			case 'url':
				return this.shell.openExternal(action.url)
			case 'launch':
				return this.launch(action.path, action.args)
			case 'shell':
				return this.runShell(action.command)
		}
	}

	/** Hold presses and releases still running, so shutdown can wait for them */
	private readonly inflight = new Set<Promise<void>>()

	private async track(op: Promise<void>): Promise<void> {
		this.inflight.add(op)
		try {
			await op
		} finally {
			this.inflight.delete(op)
		}
	}

	press(action: HoldAction): Promise<void> {
		return this.track(this.pressNow(action))
	}

	async releaseAll(): Promise<void> {
		// Let in-flight key-downs land (so they can be released) and key-ups finish
		await Promise.allSettled([...this.inflight])
		const keys: KeyDef[] = []
		for (const name of this.held.keys()) {
			const key = this.heldKeys.get(name)
			if (key) keys.push(key)
			this.held.set(name, 1) // release regardless of how many holds share it
		}
		this.holds.clear()
		await this.releaseKeys(keys).catch(() => undefined) // failures land in `stuck`
		if (this.stuck.size) await this.releaseStuck()
		if (this.stuck.size) throw new Error(`Could not release ${[...this.stuck.keys()].join(', ')}`)
	}

	private async pressNow(action: HoldAction): Promise<void> {
		if (this.stuck.size) await this.releaseStuck()
		const pressed: KeyDef[] = []
		try {
			for (const key of mustParseCombo(action.keys)) {
				const count = this.held.get(key.name) ?? 0
				if (count === 0) {
					await this.input.keyDown(key)
					this.stuck.delete(key.name) // held again: this hold's release takes care of it
				}
				this.held.set(key.name, count + 1)
				this.heldKeys.set(key.name, key)
				pressed.push(key)
			}
		} catch (e) {
			// Undo the part that did go down, so nothing is left stuck
			await this.releaseKeys(pressed)
			throw e
		}
		const stack = this.holds.get(action) ?? []
		stack.push(pressed)
		this.holds.set(action, stack)
	}

	release(action: HoldAction): Promise<void> {
		return this.track(this.releaseNow(action))
	}

	private async releaseNow(action: HoldAction): Promise<void> {
		// Only undo a press that succeeded: a failed press already rolled itself back,
		// and releasing its keys again would drop keys another hold still owns
		const stack = this.holds.get(action)
		const keys = stack?.pop()
		if (stack && !stack.length) this.holds.delete(action)
		if (this.stuck.size) await this.releaseStuck()
		if (keys) await this.releaseKeys(keys)
	}

	/** Release keys in reverse order, continuing past failures, then report the first one */
	private async releaseKeys(keys: KeyDef[]): Promise<void> {
		let firstError: unknown = null
		for (const key of [...keys].reverse()) {
			const count = this.held.get(key.name) ?? 0
			if (count <= 0) continue
			if (count > 1) {
				this.held.set(key.name, count - 1)
				continue
			}
			this.held.delete(key.name)
			this.heldKeys.delete(key.name)
			try {
				await this.input.keyUp(key)
				this.stuck.delete(key.name)
			} catch (e) {
				this.stuck.set(key.name, key)
				firstError ??= e
			}
		}
		if (firstError) throw firstError
	}

	async tapCombo(combo: string, times: number): Promise<void> {
		if (this.stuck.size) await this.releaseStuck()
		const keys = mustParseCombo(combo)
		for (let i = 0; i < times; i++) await this.tap(keys)
	}

	async scroll(dx: number, dy: number): Promise<void> {
		if (this.stuck.size) await this.releaseStuck()
		await this.input.scroll(dx, dy)
	}

	/** Tap a combo, leaving out keys a hold binding already has down (they stay down) */
	private async tap(keys: KeyDef[]): Promise<void> {
		const toTap = keys.filter((k) => !this.held.has(k.name))
		if (toTap.length) await this.input.tap(toTap)
	}

	private async launch(path: string, args: string[]): Promise<void> {
		// Absolute paths with no args (documents, shortcuts, folders, exes) go through the
		// OS shell so file associations and .lnk files work. Everything else is spawned,
		// which also resolves bare names like "wt.exe" or "code" through PATH.
		if (isAbsolute(path) && args.length === 0) {
			const err = await this.shell.openPath(path)
			if (err) throw new Error(`Could not open ${path}: ${err}`)
			return
		}
		await new Promise<void>((resolve, reject) => {
			const child = spawn(path, args, { detached: true, stdio: 'ignore', windowsHide: false })
			child.once('error', (e) => reject(new Error(`Could not launch ${path}: ${e.message}`)))
			child.once('spawn', () => {
				child.unref()
				resolve()
			})
		})
	}

	private async runShell(command: string): Promise<void> {
		await new Promise<void>((resolve, reject) => {
			const child = spawn(command, { shell: true, detached: true, stdio: 'ignore', windowsHide: true })
			child.once('error', (e) => reject(new Error(`Command failed to start: ${e.message}`)))
			child.once('spawn', () => {
				child.unref()
				resolve()
			})
		})
	}
}

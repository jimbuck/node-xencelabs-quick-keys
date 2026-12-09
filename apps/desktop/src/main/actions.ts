import { spawn } from 'child_process'
import { isAbsolute } from 'path'
import type { ExternalAction } from './config/schema'
import type { ActionSink, HoldAction } from './engine/engine'
import { mustParseCombo } from './engine/keys'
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
	constructor(private readonly input: InputBackend, private readonly shell: ShellLike) {}

	async run(action: ExternalAction): Promise<void> {
		switch (action.type) {
			case 'keys': {
				const combos = Array.isArray(action.combo) ? action.combo : [action.combo]
				for (let i = 0; i < combos.length; i++) {
					if (i > 0) await sleep(SEQUENCE_GAP_MS)
					this.input.tap(mustParseCombo(combos[i]))
				}
				return
			}
			case 'hold':
				// A hold action run as a one-shot (e.g. inside `multi`) is just a tap
				this.input.tap(mustParseCombo(action.keys))
				return
			case 'text':
				this.input.typeText(action.text)
				return
			case 'scroll': {
				const { direction, amount } = action
				if (direction === 'up') this.input.scroll(0, -amount)
				else if (direction === 'down') this.input.scroll(0, amount)
				else if (direction === 'left') this.input.scroll(-amount, 0)
				else this.input.scroll(amount, 0)
				return
			}
			case 'url':
				await this.shell.openExternal(action.url)
				return
			case 'launch':
				return this.launch(action.path, action.args)
			case 'shell':
				return this.runShell(action.command)
		}
	}

	async press(action: HoldAction): Promise<void> {
		for (const key of mustParseCombo(action.keys)) this.input.keyDown(key)
	}

	async release(action: HoldAction): Promise<void> {
		for (const key of [...mustParseCombo(action.keys)].reverse()) this.input.keyUp(key)
	}

	async tapCombo(combo: string, times: number): Promise<void> {
		const keys = mustParseCombo(combo)
		for (let i = 0; i < times; i++) this.input.tap(keys)
	}

	async scroll(dx: number, dy: number): Promise<void> {
		this.input.scroll(dx, dy)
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

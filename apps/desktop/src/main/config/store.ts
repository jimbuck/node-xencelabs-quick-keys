import { existsSync, FSWatcher, mkdirSync, readFileSync, statSync, watch, writeFileSync } from 'fs'
import { basename, dirname } from 'path'
import { parseConfig, ParseResult } from './load'

/**
 * Owns config.yaml: creates it from the default on first run, and calls back
 * with a fresh parse whenever it changes on disk.
 */
export class ConfigStore {
	private watcher: FSWatcher | null = null
	private debounce: NodeJS.Timeout | null = null
	private retry: NodeJS.Timeout | null = null
	private closed = false
	readonly createdFresh: boolean

	constructor(readonly path: string, private readonly defaultPath: string, private readonly retryMs = 2000) {
		this.createdFresh = !existsSync(path)
		if (this.createdFresh) this.reset()
	}

	/** Replace the config with the shipped default */
	reset(): void {
		mkdirSync(dirname(this.path), { recursive: true })
		// read + write rather than copyFile, so the default can live inside Electron's asar archive
		writeFileSync(this.path, readFileSync(this.defaultPath))
	}

	load(): ParseResult {
		let text: string
		try {
			text = readFileSync(this.path, 'utf8')
		} catch (e) {
			return { ok: false, errors: [`Could not read ${this.path}: ${(e as Error).message}`] }
		}
		return parseConfig(text)
	}

	/**
	 * Watch the folder rather than the file: many editors save by writing a temp
	 * file and renaming it over the original, which breaks a file watch. If the
	 * watch fails or the folder is deleted or replaced, report it and keep retrying
	 * until the folder is back; manual Reload keeps working meanwhile.
	 */
	watch(onChange: () => void, onStatus: (message: string) => void = () => undefined): void {
		const name = basename(this.path)
		const dir = dirname(this.path)
		// Which folder is on disk right now. A watch stays tied to the folder it was
		// opened on, so a deleted and recreated folder needs a new watch.
		const folderId = (): string | null => {
			try {
				const s = statSync(dir, { bigint: true })
				return `${s.dev}:${s.ino}`
			} catch {
				return null
			}
		}
		const start = (): boolean => {
			try {
				const watching = folderId()
				this.watcher = watch(dir, (_event, file) => {
					// Linux reports a deleted folder as ordinary events, not as an error
					if (folderId() !== watching) return void fail(new Error('the folder was removed or replaced'))
					if (file && file.toString() !== name) return
					if (this.debounce) clearTimeout(this.debounce)
					this.debounce = setTimeout(onChange, 250)
				})
			} catch (e) {
				return fail(e)
			}
			this.watcher.on('error', fail)
			return true
		}
		const fail = (e: unknown): false => {
			this.watcher?.close()
			this.watcher = null
			if (!this.retry && !this.closed) {
				onStatus(`Stopped watching the config folder (${(e as Error).message}); retrying`)
				this.retry = setInterval(() => {
					if (this.closed || !existsSync(dir) || !start()) return
					if (this.retry) clearInterval(this.retry)
					this.retry = null
					onStatus('Watching the config folder again')
					onChange()
				}, this.retryMs)
			}
			return false
		}
		start()
	}

	close(): void {
		this.closed = true
		this.watcher?.close()
		if (this.debounce) clearTimeout(this.debounce)
		if (this.retry) clearInterval(this.retry)
	}
}

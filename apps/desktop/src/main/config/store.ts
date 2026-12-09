import { existsSync, FSWatcher, mkdirSync, readFileSync, watch, writeFileSync } from 'fs'
import { basename, dirname } from 'path'
import { parseConfig, ParseResult } from './load'

/**
 * Owns config.yaml: creates it from the default on first run, and calls back
 * with a fresh parse whenever it changes on disk.
 */
export class ConfigStore {
	private watcher: FSWatcher | null = null
	private debounce: NodeJS.Timeout | null = null
	readonly createdFresh: boolean

	constructor(readonly path: string, private readonly defaultPath: string) {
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
	 * file and renaming it over the original, which breaks a file watch.
	 */
	watch(onChange: () => void): void {
		const name = basename(this.path)
		this.watcher = watch(dirname(this.path), (_event, file) => {
			if (file && file.toString() !== name) return
			if (this.debounce) clearTimeout(this.debounce)
			this.debounce = setTimeout(onChange, 250)
		})
	}

	close(): void {
		this.watcher?.close()
		if (this.debounce) clearTimeout(this.debounce)
	}
}

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { ConfigStore } from '../src/main/config/store'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function until(check: () => boolean, timeoutMs = 4000): Promise<boolean> {
	const end = Date.now() + timeoutMs
	while (Date.now() < end) {
		if (check()) return true
		await wait(25)
	}
	return check()
}

describe('ConfigStore.watch', () => {
	let root = ''
	let store: ConfigStore | null = null

	function setup() {
		root = mkdtempSync(join(tmpdir(), 'qk-store-'))
		const defaults = join(root, 'default.yaml')
		writeFileSync(defaults, 'global: { keys: [] }\n')
		const dir = join(root, 'cfg')
		store = new ConfigStore(join(dir, 'config.yaml'), defaults, 50)
		return { dir, path: join(dir, 'config.yaml') }
	}

	afterEach(() => {
		store?.close()
		store = null
		if (root) rmSync(root, { recursive: true, force: true })
	})

	it('calls back when the config file is saved', async () => {
		const { path } = setup()
		let changes = 0
		store?.watch(() => changes++)
		await wait(50)
		writeFileSync(path, 'global: { keys: [] }\n# edited\n')
		expect(await until(() => changes > 0)).toBe(true)
	})

	// Linux reports a deleted folder as ordinary events rather than a watcher error.
	// (On Windows the folder cannot be recreated while the old watch is still open.)
	it.runIf(process.platform === 'linux')('picks the folder up again after it is deleted and recreated', async () => {
		const { dir, path } = setup()
		let changes = 0
		const status: string[] = []
		store?.watch(
			() => changes++,
			(m) => status.push(m)
		)
		await wait(50)

		rmSync(dir, { recursive: true, force: true })
		expect(await until(() => status.some((m) => m.startsWith('Stopped watching')))).toBe(true)

		mkdirSync(dir, { recursive: true })
		writeFileSync(path, 'global: { keys: [] }\n')
		expect(await until(() => status.includes('Watching the config folder again'))).toBe(true)

		// Edits in the new folder are seen again
		await wait(350)
		const before = changes
		writeFileSync(path, 'global: { keys: [] }\n# edited\n')
		expect(await until(() => changes > before)).toBe(true)
	})
})

import { describe, expect, it } from 'vitest'
import { ActionRunner, ShellLike } from '../src/main/actions'
import type { KeyDef } from '../src/main/engine/keys'
import type { InputBackend } from '../src/main/platform/types'

class FakeInput implements InputBackend {
	readonly name = 'fake'
	calls: string[] = []
	failDown = new Set<string>()
	tap(keys: KeyDef[]) {
		this.calls.push(`tap ${keys.map((k) => k.name).join('+')}`)
	}
	async keyDown(key: KeyDef) {
		if (this.failDown.has(key.name)) throw new Error(`cannot press ${key.name}`)
		this.calls.push(`down ${key.name}`)
	}
	failUp = new Set<string>()
	keyUp(key: KeyDef) {
		if (this.failUp.has(key.name)) throw new Error(`cannot release ${key.name}`)
		this.calls.push(`up ${key.name}`)
	}
	typeText() {}
	scroll(dx: number, dy: number) {
		this.calls.push(`scroll ${dx},${dy}`)
	}
}

const shell: ShellLike = { openExternal: async () => undefined, openPath: async () => '' }

describe('ActionRunner', () => {
	it('keeps a shared key down until the last hold releases it', async () => {
		const input = new FakeInput()
		const runner = new ActionRunner(input, shell)
		const both = { type: 'hold', keys: 'Ctrl+Shift' } as const
		const ctrl = { type: 'hold', keys: 'Ctrl' } as const
		await runner.press(both)
		await runner.press(ctrl)
		await runner.release(both)
		expect(input.calls).toEqual(['down Ctrl', 'down Shift', 'up Shift'])
		await runner.release(ctrl)
		expect(input.calls).toEqual(['down Ctrl', 'down Shift', 'up Shift', 'up Ctrl'])
	})

	it('taps leave held keys alone', async () => {
		const input = new FakeInput()
		const runner = new ActionRunner(input, shell)
		await runner.press({ type: 'hold', keys: 'Ctrl' })
		await runner.run({ type: 'keys', combo: 'Ctrl+C' })
		expect(input.calls).toEqual(['down Ctrl', 'tap C'])
	})

	it('rolls back a partly pressed hold', async () => {
		const input = new FakeInput()
		input.failDown.add('Shift')
		const runner = new ActionRunner(input, shell)
		await expect(runner.press({ type: 'hold', keys: 'Ctrl+Shift' })).rejects.toThrow('cannot press Shift')
		expect(input.calls).toEqual(['down Ctrl', 'up Ctrl'])
		// Nothing is left counted as held
		await runner.run({ type: 'keys', combo: 'Ctrl+C' })
		expect(input.calls.at(-1)).toBe('tap Ctrl+C')
	})

	it('releaseAll waits for a key-down still in flight', async () => {
		const input = new FakeInput()
		let finish!: () => void
		input.keyDown = (key: KeyDef) =>
			new Promise<void>((resolve) => {
				finish = () => {
					input.calls.push(`down ${key.name}`)
					resolve()
				}
			})
		const runner = new ActionRunner(input, shell)
		const press = runner.press({ type: 'hold', keys: 'Shift' })
		const released = runner.releaseAll()
		finish()
		await Promise.all([press, released])
		expect(input.calls).toEqual(['down Shift', 'up Shift'])
	})

	it('releaseAll lets go of keys shared by several holds', async () => {
		const input = new FakeInput()
		const runner = new ActionRunner(input, shell)
		await runner.press({ type: 'hold', keys: 'Ctrl' })
		await runner.press({ type: 'hold', keys: 'Ctrl+Shift' })
		await runner.releaseAll()
		expect(input.calls).toEqual(['down Ctrl', 'down Shift', 'up Shift', 'up Ctrl'])
	})

	it('releasing a failed hold leaves keys another hold owns', async () => {
		const input = new FakeInput()
		input.failDown.add('F24')
		const runner = new ActionRunner(input, shell)
		const ctrl = { type: 'hold', keys: 'Ctrl' } as const
		const broken = { type: 'hold', keys: 'Ctrl+F24' } as const
		await runner.press(ctrl)
		await expect(runner.press(broken)).rejects.toThrow('cannot press F24')
		await runner.release(broken) // the engine still sends this on key-up
		expect(input.calls).toEqual(['down Ctrl'])
		await runner.release(ctrl)
		expect(input.calls).toEqual(['down Ctrl', 'up Ctrl'])
	})

	it('releaseAll waits for a key-up still in flight', async () => {
		const input = new FakeInput()
		const runner = new ActionRunner(input, shell)
		const shift = { type: 'hold', keys: 'Shift' } as const
		await runner.press(shift)
		let finish!: () => void
		input.keyUp = (key: KeyDef) =>
			new Promise<void>((resolve) => {
				finish = () => {
					input.calls.push(`up ${key.name}`)
					resolve()
				}
			})
		const release = runner.release(shift)
		let done = false
		const all = runner.releaseAll().then(() => (done = true))
		await Promise.resolve()
		await Promise.resolve()
		expect(done).toBe(false)
		finish()
		await Promise.all([release, all])
		expect(input.calls).toEqual(['down Shift', 'up Shift'])
	})
	it('releaseAll retries a key whose release failed', async () => {
		const input = new FakeInput()
		const runner = new ActionRunner(input, shell)
		const ctrl = { type: 'hold', keys: 'Ctrl' } as const
		await runner.press(ctrl)
		input.failUp.add('Ctrl') // e.g. Windows blocks input while an elevated window has focus
		await expect(runner.release(ctrl)).rejects.toThrow('cannot release Ctrl')
		await expect(runner.releaseAll()).rejects.toThrow('Ctrl')
		expect(input.calls).toEqual(['down Ctrl'])

		input.failUp.clear()
		await runner.releaseAll()
		expect(input.calls).toEqual(['down Ctrl', 'up Ctrl'])
		// Released once, not again
		await runner.releaseAll()
		expect(input.calls).toEqual(['down Ctrl', 'up Ctrl'])
	})

	it('releases a stuck key before the next action', async () => {
		const input = new FakeInput()
		const runner = new ActionRunner(input, shell)
		const ctrl = { type: 'hold', keys: 'Ctrl' } as const
		await runner.press(ctrl)
		input.failUp.add('Ctrl')
		await expect(runner.release(ctrl)).rejects.toThrow('cannot release Ctrl')

		// Still blocked: the action runs anyway
		await runner.run({ type: 'keys', combo: 'A' })
		expect(input.calls).toEqual(['down Ctrl', 'tap A'])

		input.failUp.clear()
		await runner.run({ type: 'keys', combo: 'B' })
		expect(input.calls).toEqual(['down Ctrl', 'tap A', 'up Ctrl', 'tap B'])
	})

	it('a stuck key that is held again is released by that hold', async () => {
		const input = new FakeInput()
		const runner = new ActionRunner(input, shell)
		const ctrl = { type: 'hold', keys: 'Ctrl' } as const
		await runner.press(ctrl)
		input.failUp.add('Ctrl')
		await expect(runner.release(ctrl)).rejects.toThrow('cannot release Ctrl')
		await runner.press(ctrl)
		input.failUp.clear()
		await runner.release(ctrl)
		await runner.releaseAll()
		expect(input.calls.filter((c) => c === 'up Ctrl')).toHaveLength(1)
	})
})

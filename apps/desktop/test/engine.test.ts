import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseConfig } from '../src/main/config/load'
import type { Config, ExternalAction } from '../src/main/config/schema'
import type { DisplayDevice } from '../src/main/engine/display'
import { ActionSink, Engine, HoldAction } from '../src/main/engine/engine'
import type { WindowContext } from '../src/shared/types'
import { ActionRunner } from '../src/main/actions'
import type { KeyDef } from '../src/main/engine/keys'
import type { InputBackend } from '../src/main/platform/types'

class RecordingInput implements InputBackend {
	readonly name = 'recording'
	calls: string[] = []
	tap(keys: KeyDef[]) {
		this.calls.push(`tap ${keys.map((k) => k.name).join('+')}`)
	}
	keyDown(key: KeyDef) {
		this.calls.push(`down ${key.name}`)
	}
	keyUp(key: KeyDef) {
		this.calls.push(`up ${key.name}`)
	}
	typeText() {}
	scroll() {}
}

function cfg(yaml: string): Config {
	const res = parseConfig(yaml)
	if (!res.ok) throw new Error(res.errors.join('\n'))
	return res.config
}

class FakeSink implements ActionSink {
	calls: string[] = []
	async run(a: ExternalAction) {
		this.calls.push(a.type === 'keys' ? `keys ${[a.combo].flat().join(',')}` : `${a.type}`)
	}
	async press(a: HoldAction) {
		this.calls.push(`press ${a.keys}`)
	}
	async release(a: HoldAction) {
		this.calls.push(`release ${a.keys}`)
	}
	async tapCombo(combo: string, times: number) {
		this.calls.push(`tap ${combo} x${times}`)
	}
	async scroll(dx: number, dy: number) {
		this.calls.push(`scroll ${dx},${dy}`)
	}
	async releaseAll() {
		this.calls.push('releaseAll')
	}
}

class FakeDevice implements DisplayDevice {
	writes: string[] = []
	labels: string[] = new Array(8).fill('?')
	color = ''
	overlays: string[] = []
	async setKeyText(i: number, t: string) {
		this.labels[i] = t
		this.writes.push(`label ${i}=${t}`)
	}
	async setWheelColor(r: number, g: number, b: number) {
		this.color = `${r},${g},${b}`
		this.writes.push(`color ${this.color}`)
	}
	async showOverlayText(_d: number, t: string) {
		this.overlays.push(t)
	}
	async setDisplayBrightness() {
		this.writes.push('brightness')
	}
	async setDisplayOrientation() {
		this.writes.push('orientation')
	}
	async setWheelSpeed() {
		this.writes.push('speed')
	}
	async setSleepTimeout() {
		this.writes.push('sleep')
	}
}

const ctx = (process: string, title = '', pid = 100): WindowContext => ({ process, title, path: `C:\\x\\${process}.exe`, pid })

const YAML = `
device: { color: "#000000" }
global:
  keys:
    - { label: G0, keys: Ctrl+C }
    - { label: G1, hold: Shift }
    - null
    - { label: G3, keys: Ctrl+V }
buttons:
  "8": { tap: { page: next }, hold: { wheelMode: next } }
  "9": { tap: { pin: true } }
wheel: [ { name: Scroll }, { name: Vol, left: VolumeDown, right: VolumeUp } ]
apps:
  - id: browser
    name: Browser
    match: { process: [chrome] }
    color: "#ff0000"
    pages:
      - { name: Nav, keys: [ { label: Back, keys: Alt+Left } ] }
      - { name: Tabs, keys: [ { label: Close, keys: Ctrl+W } ] }
    wheel:
      - { name: Scroll, step: 2 }
      - { name: Tabs, left: Ctrl+PageUp, right: Ctrl+PageDown }
  - id: editor
    match: { process: resolve }
    keys: [ { label: Play, keys: Space } ]
    wheel: [ { name: Scrub, left: Left, right: Right, accel: true }, { name: Zoom, left: Ctrl+Minus, right: Ctrl+Equal } ]
  - id: titled
    match: { title: "YouTube" }
    keys: [ { label: YT, keys: K } ]
fallback:
  name: Default
  keys: [ { label: Play, keys: MediaPlayPause } ]
`

describe('Engine', () => {
	let sink: FakeSink
	let dev: FakeDevice
	let engine: Engine

	beforeEach(() => {
		vi.useFakeTimers()
		sink = new FakeSink()
		dev = new FakeDevice()
		engine = new Engine(cfg(YAML), { sink, ownPid: 999 })
		engine.attachDevice(dev)
	})
	afterEach(() => {
		vi.useRealTimers()
	})

	async function settle() {
		await vi.runOnlyPendingTimersAsync()
		await engine.drain()
		await engine.flushDisplay()
	}

	async function focus(c: WindowContext | null) {
		engine.setContext(c)
		await vi.advanceTimersByTimeAsync(200)
		await settle()
	}

	it('starts on the fallback profile and writes all labels + settings', async () => {
		await settle()
		expect(engine.activeProfileId).toBe('__fallback__')
		expect(dev.labels).toEqual(['G0', 'G1', '', 'G3', 'Play', '', '', ''])
		expect(dev.color).toBe('0,0,0')
		expect(dev.writes.slice(0, 4)).toEqual(['brightness', 'orientation', 'speed', 'sleep'])
	})

	it('switches the bottom row with the focused app, keeping the top row', async () => {
		await settle()
		dev.writes = []
		await focus(ctx('chrome'))
		expect(engine.activeProfileId).toBe('browser')
		expect(dev.labels).toEqual(['G0', 'G1', '', 'G3', 'Back', '', '', ''])
		expect(dev.color).toBe('255,0,0')
		// Only the changed label and the color were written; top row untouched
		expect(dev.writes).toEqual(['label 4=Back', 'color 255,0,0'])
	})

	it('matches process names case-insensitively, with or without .exe', async () => {
		await focus({ process: 'Resolve.EXE', title: '', path: '', pid: 5 })
		expect(engine.activeProfileId).toBe('editor')
	})

	it('matches by window title regex', async () => {
		await focus(ctx('firefox', 'Cats - YouTube'))
		expect(engine.activeProfileId).toBe('titled')
	})

	it('debounces rapid focus changes', async () => {
		await settle()
		dev.writes = []
		engine.setContext(ctx('chrome'))
		await vi.advanceTimersByTimeAsync(50)
		engine.setContext(ctx('resolve'))
		await vi.advanceTimersByTimeAsync(50)
		engine.setContext(ctx('chrome', 'x', 2))
		await vi.advanceTimersByTimeAsync(200)
		await settle()
		expect(engine.activeProfileId).toBe('browser')
		expect(dev.writes.filter((w) => w.startsWith('label'))).toEqual(['label 4=Back'])
	})

	it('keeps the current profile when no window has focus', async () => {
		await focus(ctx('chrome'))
		await focus(null)
		expect(engine.activeProfileId).toBe('browser')
		await focus(ctx('explorer'))
		expect(engine.activeProfileId).toBe('__fallback__')
	})

	it('ignores our own window and configured processes', async () => {
		await focus(ctx('chrome'))
		await focus({ process: 'quickkeys', title: 'Status', path: '', pid: 999 })
		expect(engine.activeProfileId).toBe('browser')
	})

	it('runs key actions from both rows', async () => {
		await focus(ctx('chrome'))
		engine.keyDown(0)
		engine.keyUp(0)
		engine.keyDown(4)
		engine.keyUp(4)
		engine.keyDown(2) // blank key: nothing
		engine.keyUp(2)
		await settle()
		expect(sink.calls).toEqual(['keys Ctrl+C', 'keys Alt+Left'])
	})

	it('presses and releases hold actions', async () => {
		engine.keyDown(1)
		await settle()
		expect(sink.calls).toEqual(['press Shift'])
		engine.keyUp(1)
		await settle()
		expect(sink.calls).toEqual(['press Shift', 'release Shift'])
	})

	it('releases held keys when the device disconnects', async () => {
		engine.keyDown(1)
		engine.detachDevice()
		await settle()
		expect(sink.calls).toEqual(['press Shift', 'release Shift'])
	})

	it('dial tap pages through the app row and remembers the page per app', async () => {
		await focus(ctx('chrome'))
		engine.keyDown(8)
		engine.keyUp(8)
		await settle()
		expect(dev.labels[4]).toBe('Close')
		expect(dev.overlays).toEqual(['Browser 2/2 Tabs'])
		expect(engine.getState().profile.page).toBe(1)

		await focus(ctx('resolve'))
		expect(dev.labels[4]).toBe('Play')
		await focus(ctx('chrome'))
		expect(dev.labels[4]).toBe('Close')

		// wraps around
		engine.keyDown(8)
		engine.keyUp(8)
		await settle()
		expect(dev.labels[4]).toBe('Back')
	})

	it('a dial tap applies to the app it started in, even if focus moves before release', async () => {
		await focus(ctx('chrome'))
		engine.keyDown(8)
		engine.setContext(ctx('resolve')) // one-page profile, where a tap would switch the wheel mode
		await vi.advanceTimersByTimeAsync(200) // past the focus debounce, short of a long press
		expect(engine.activeProfileId).toBe('editor')
		engine.keyUp(8)
		await settle()
		expect(engine.getState().profile.wheelMode).toBe('Scrub')

		await focus(ctx('chrome'))
		expect(engine.getState().profile.page).toBe(1)
		expect(engine.getState().profile.wheelMode).toBe('Scroll')
	})

	it('dial hold switches the wheel mode', async () => {
		await focus(ctx('chrome'))
		engine.keyDown(8)
		await vi.advanceTimersByTimeAsync(450)
		engine.keyUp(8)
		await settle()
		expect(engine.getState().profile.wheelMode).toBe('Tabs')
		expect(dev.labels[4]).toBe('Back') // page unchanged
		expect(dev.overlays).toEqual(['Wheel: Tabs'])
	})

	it('dial tap on a one-page app switches wheel mode instead', async () => {
		await focus(ctx('resolve'))
		engine.keyDown(8)
		engine.keyUp(8)
		await settle()
		expect(engine.getState().profile.wheelMode).toBe('Zoom')
	})

	it('wheel scrolls in scroll modes, batching ticks', async () => {
		await focus(ctx('chrome'))
		engine.wheel(1)
		engine.wheel(1)
		engine.wheel(1)
		await settle()
		engine.wheel(-1)
		await settle()
		expect(sink.calls).toEqual(['scroll 0,6', 'scroll 0,-2'])
	})

	it('wheel sends keys in key modes, with acceleration when enabled', async () => {
		await focus(ctx('resolve'))
		engine.wheel(1)
		await settle()
		expect(sink.calls).toEqual(['tap Right x1'])
		sink.calls = []
		for (let i = 0; i < 5; i++) engine.wheel(-1)
		await settle()
		expect(sink.calls).toEqual(['tap Left x10'])
	})

	it('uses the global wheel list when a profile has none', async () => {
		engine.wheel(-1)
		await settle()
		expect(sink.calls).toEqual(['scroll 0,-1'])
	})

	it('pin keeps the profile while focus moves', async () => {
		await focus(ctx('chrome'))
		engine.keyDown(9)
		engine.keyUp(9)
		await settle()
		await focus(ctx('resolve'))
		expect(engine.activeProfileId).toBe('browser')
		engine.togglePin()
		await settle()
		expect(engine.activeProfileId).toBe('editor')
	})

	it('rewrites everything on a new device after reconnect', async () => {
		await settle()
		engine.detachDevice()
		const dev2 = new FakeDevice()
		engine.attachDevice(dev2)
		await settle()
		expect(dev2.labels).toEqual(['G0', 'G1', '', 'G3', 'Play', '', '', ''])
	})

	it('respects custom row mapping', async () => {
		engine.setConfig(cfg(YAML.replace('device: { color: "#000000" }', 'device: { globalRow: [4,5,6,7], appRow: [3,2,1,0] }')))
		await settle()
		expect(dev.labels).toEqual(['', '', '', 'Play', 'G0', 'G1', '', 'G3'])
		engine.keyDown(3)
		engine.keyUp(3)
		await settle()
		expect(sink.calls).toEqual(['keys MediaPlayPause'])
	})

	it('keeps the profile on a config reload and clamps the page', async () => {
		await focus(ctx('chrome'))
		engine.keyDown(8)
		engine.keyUp(8)
		await settle()
		engine.setConfig(cfg(YAML.replace(/      - \{ name: Tabs, keys:.*\n/, '')))
		await settle()
		expect(engine.activeProfileId).toBe('browser')
		expect(engine.getState().profile.page).toBe(0)
		expect(dev.labels[4]).toBe('Back')
	})

	it('runs multi actions in order with delays', async () => {
		engine.setConfig(
			cfg(`global: { keys: [ { label: M, multi: [Ctrl+A, { page: next }, Ctrl+C], delayMs: 20 } ] }`)
		)
		engine.keyDown(0)
		engine.keyUp(0)
		await vi.advanceTimersByTimeAsync(100)
		await settle()
		expect(sink.calls).toEqual(['keys Ctrl+A', 'keys Ctrl+C'])
	})

	it('skips processes listed under ignore.process', async () => {
		engine.setConfig(cfg(YAML + `ignore: { process: [explorer] }\n`))
		await focus(ctx('chrome'))
		await focus(ctx('explorer'))
		expect(engine.activeProfileId).toBe('browser')
	})

	it('waits delayMs between multi steps', async () => {
		engine.setConfig(cfg(`global: { keys: [ { label: M, multi: [Ctrl+A, Ctrl+C], delayMs: 100 } ] }`))
		engine.keyDown(0)
		engine.keyUp(0)
		await vi.advanceTimersByTimeAsync(50)
		expect(sink.calls).toEqual(['keys Ctrl+A'])
		await vi.advanceTimersByTimeAsync(60)
		expect(sink.calls).toEqual(['keys Ctrl+A', 'keys Ctrl+C'])
	})

	it('inverts the wheel direction in key and scroll modes', async () => {
		engine.setConfig(
			cfg(`
buttons: { "8": { hold: { wheelMode: next } } }
wheel: [ { name: K, left: Left, right: Right, invert: true }, { name: S, invert: true } ]
`)
		)
		engine.wheel(1)
		await settle()
		engine.keyDown(8)
		await vi.advanceTimersByTimeAsync(450)
		engine.keyUp(8)
		await settle()
		engine.wheel(1)
		await settle()
		expect(sink.calls).toEqual(['tap Left x1', 'scroll 0,-1'])
	})

	it('applies a delayed page action to the profile it came from', async () => {
		engine.setConfig(
			cfg(`
apps:
  - id: a
    match: { process: chrome }
    pages:
      - { keys: [ { label: Go, multi: [Ctrl+A, { page: next }], delayMs: 1000 } ] }
      - { keys: [ { label: A2, keys: X } ] }
  - id: b
    match: { process: resolve }
    pages:
      - { keys: [ { label: B1, keys: Y } ] }
      - { keys: [ { label: B2, keys: Z } ] }
`)
		)
		await focus(ctx('chrome'))
		engine.keyDown(4)
		engine.keyUp(4)
		await focus(ctx('resolve'))
		await vi.advanceTimersByTimeAsync(1000)
		await settle()
		expect(engine.activeProfileId).toBe('b')
		expect(dev.labels[4]).toBe('B1')
		await focus(ctx('chrome'))
		expect(dev.labels[4]).toBe('A2')
	})

	it('shutdown releases held keys and then ignores input', async () => {
		engine.keyDown(1)
		await settle()
		await engine.shutdown()
		engine.keyDown(0)
		engine.keyUp(0)
		engine.wheel(1)
		await settle()
		expect(sink.calls).toEqual(['press Shift', 'releaseAll'])
	})

	it('shutdown releases a hold whose release is queued behind a delayed action', async () => {
		const input = new RecordingInput()
		const runner = new ActionRunner(input, { openExternal: async () => undefined, openPath: async () => '' })
		const e = new Engine(
			cfg(`global: { keys: [ { label: M, multi: [Ctrl+A, Ctrl+C], delayMs: 5000 }, { label: S, hold: Shift } ] }`),
			{ sink: runner, ownPid: 999 }
		)
		e.keyDown(1) // Shift down
		await vi.advanceTimersByTimeAsync(0)
		e.keyDown(0)
		e.keyUp(0) // multi now waiting 5 s
		await vi.advanceTimersByTimeAsync(0)
		e.keyUp(1) // release queued behind the multi
		await e.shutdown()
		expect(input.calls).toContain('up Shift')
		expect(input.calls.indexOf('up Shift')).toBeGreaterThan(input.calls.indexOf('down Shift'))
	})

	it('reports live key, dial, and profile detail for the status window', async () => {
		await focus(ctx('chrome'))
		let s = engine.getState()
		expect(s.profile.pages).toEqual(['Nav', 'Tabs'])
		expect(s.profile.wheelModes).toEqual(['Scroll', 'Tabs'])
		expect(s.profile.isFallback).toBe(false)
		expect(s.device.held).toEqual([])

		const seq = s.device.keySeq
		engine.keyDown(1)
		engine.keyDown(4)
		s = engine.getState()
		expect(s.device.keySeq).toBe(seq + 2)
		expect([...s.device.held].sort()).toEqual([1, 4])
		engine.keyUp(4)
		expect(engine.getState().device.held).toEqual([1])
		engine.keyUp(1)

		engine.wheel(1)
		engine.wheel(1)
		engine.wheel(-1)
		expect(engine.getState().device.wheelTicks).toBe(1)

		await focus(ctx('notepad'))
		s = engine.getState()
		expect(s.profile.isFallback).toBe(true)
		expect(s.profile.pages).toEqual([null])
	})

	it('clears held keys when the device disconnects', () => {
		engine.keyDown(1)
		expect(engine.getState().device.held).toEqual([1])
		engine.detachDevice()
		expect(engine.getState().device.held).toEqual([])
	})

	it('selects a page or wheel mode by index from the status window', async () => {
		await focus(ctx('chrome'))
		engine.selectPage(1)
		await settle()
		expect(engine.getState().profile.page).toBe(1)
		expect(dev.labels[4]).toBe('Close')
		expect(dev.overlays).toEqual(['Browser 2/2 Tabs'])

		engine.selectWheelMode(1)
		await settle()
		expect(engine.getState().profile.wheelMode).toBe('Tabs')

		// Out of range or malformed input changes nothing
		engine.selectPage(7)
		engine.selectPage(-1)
		engine.selectPage(0.5)
		engine.selectWheelMode(9)
		engine.selectWheelMode(Number.NaN)
		await settle()
		expect(engine.getState().profile.page).toBe(1)
		expect(engine.getState().profile.wheelMode).toBe('Tabs')

		// The choice is remembered per app, like a change made on the device
		await focus(ctx('resolve'))
		await focus(ctx('chrome'))
		expect(engine.getState().profile.page).toBe(1)
		expect(dev.labels[4]).toBe('Close')
	})

	it('logs failed actions instead of throwing', async () => {
		sink.run = async () => {
			throw new Error('boom')
		}
		engine.keyDown(0)
		await settle()
		expect(engine.getState().log.some((l) => l.includes('Action failed: boom'))).toBe(true)
	})
})

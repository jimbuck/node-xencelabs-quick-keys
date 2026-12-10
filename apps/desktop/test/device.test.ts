import { EventEmitter } from 'events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const managers = vi.hoisted(() => ({ list: [] as unknown[] }))

vi.mock('@xencelabs-quick-keys/node', async () => {
	const { EventEmitter } = await import('events')
	class XencelabsQuickKeysManager extends EventEmitter {
		constructor() {
			super()
			managers.list.push(this)
		}
		async scanDevices() {}
		async closeAll() {}
	}
	return { XencelabsQuickKeysManager, WheelEvent: { Left: 'left', Right: 'right' } }
})

import { DeviceService } from '../src/main/device'
import type { Engine } from '../src/main/engine/engine'

class FakeDevice extends EventEmitter {
	private pending: Array<() => void> = []
	stops = 0
	constructor(readonly label: string) {
		super()
	}
	startData(): Promise<void> {
		return new Promise((resolve) => this.pending.push(resolve))
	}
	/** Let the oldest pending startData() finish */
	started(): void {
		this.pending.shift()?.()
	}
	async stopData(): Promise<void> {
		this.stops++
	}
}

const tick = () => new Promise((resolve) => setImmediate(resolve))

describe('DeviceService', () => {
	let attached: string[]
	let detached: number
	let manager: EventEmitter

	beforeEach(() => {
		attached = []
		detached = 0
		const engine = {
			attachDevice: (d: FakeDevice) => attached.push(d.label),
			detachDevice: () => detached++,
			log: () => undefined,
			keyDown: () => undefined,
			keyUp: () => undefined,
			wheel: () => undefined,
			setBattery: () => undefined,
		}
		new DeviceService(engine as unknown as Engine)
		manager = managers.list.at(-1) as EventEmitter
	})

	it('attaches a device once its data stream has started', async () => {
		const a = new FakeDevice('A')
		manager.emit('connect', a)
		await tick()
		expect(attached).toEqual([])
		a.started()
		await tick()
		expect(attached).toEqual(['A'])
	})

	it('promotes a standby when the active device disconnects', async () => {
		const a = new FakeDevice('A')
		const b = new FakeDevice('B')
		manager.emit('connect', a)
		a.started()
		await tick()
		manager.emit('connect', b)
		manager.emit('disconnect', a)
		b.started()
		await tick()
		expect(attached).toEqual(['A', 'B'])
		expect(detached).toBe(1)
	})

	it('does not attach a standby that disconnected while it was starting', async () => {
		const a = new FakeDevice('A')
		const b = new FakeDevice('B')
		manager.emit('connect', a)
		a.started()
		await tick()
		manager.emit('connect', b)
		// A dongle closing reports both of its devices gone, one after the other
		manager.emit('disconnect', a)
		manager.emit('disconnect', b)
		b.started()
		await tick()
		expect(attached).toEqual(['A'])
	})

	it('attaches once when the same device reconnects while it was starting', async () => {
		const a = new FakeDevice('A')
		manager.emit('connect', a)
		manager.emit('disconnect', a)
		manager.emit('connect', a)
		a.started() // the first, abandoned start
		await tick()
		expect(attached).toEqual([])
		a.started()
		await tick()
		expect(attached).toEqual(['A'])
	})
})

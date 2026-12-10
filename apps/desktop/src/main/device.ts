import { WheelEvent, XencelabsQuickKeys, XencelabsQuickKeysManager } from '@xencelabs-quick-keys/node'
import type { Engine } from './engine/engine'
import { errorText } from './engine/engine'

const SCAN_INTERVAL_MS = 2000

/**
 * Finds the Quick Keys (wired, or through the wireless dongle), forwards its input
 * to the engine and hands it to the engine for display updates.
 *
 * The upstream manager handles the dongle: it emits `connect` each time the
 * remote wakes or pairs, and `disconnect` when it sleeps or is unplugged. The same
 * device object can come back after a wake, so every session pairs startData()
 * with stopData() to avoid stacking duplicate data listeners. Each `connect` makes
 * the engine rewrite every label, since the remote forgets them.
 *
 * Only one device drives the engine at a time. Others that connect wait as
 * standbys and take over if the active one goes away.
 */
export class DeviceService {
	private readonly manager = new XencelabsQuickKeysManager()
	private current: XencelabsQuickKeys | null = null
	private readonly standby: XencelabsQuickKeys[] = []
	private timer: NodeJS.Timeout | null = null
	private scanning = false
	private stopped = false
	/** Bumped whenever the active device changes, so a slow activation can tell it was superseded */
	private session = 0

	constructor(private readonly engine: Engine) {
		this.manager.on('connect', (device) => {
			if (this.stopped) return
			if (this.current) {
				if (this.current !== device && !this.standby.includes(device)) {
					this.standby.push(device)
					this.engine.log('Another Quick Keys connected; it will be used if the current one disconnects')
				}
				return
			}
			this.activate(device).catch((e) => this.engine.log(`Device setup failed: ${errorText(e)}`))
		})
		this.manager.on('disconnect', (device) => {
			const waiting = this.standby.indexOf(device)
			if (waiting >= 0) this.standby.splice(waiting, 1)
			if (device !== this.current) return
			this.deactivate(device)
			this.engine.detachDevice()
			const next = this.standby.shift()
			if (next && !this.stopped) {
				this.activate(next).catch((e) => this.engine.log(`Device setup failed: ${errorText(e)}`))
			}
		})
		this.manager.on('error', (e) => this.engine.log(`Device error: ${errorText(e)}`))
	}

	start(): void {
		void this.scan()
		this.timer = setInterval(() => void this.scan(), SCAN_INTERVAL_MS)
	}

	/** Stop for quitting: release held keys first, then let go of the hardware */
	async stop(): Promise<void> {
		this.stopped = true
		if (this.timer) clearInterval(this.timer)
		this.timer = null
		await this.engine.shutdown()
		if (this.current) this.deactivate(this.current)
		await this.engine.flushDisplay().catch(() => undefined)
		await this.manager.closeAll()
	}

	private async scan(): Promise<void> {
		if (this.scanning) return
		this.scanning = true
		try {
			await this.manager.scanDevices()
		} catch (e) {
			this.engine.log(`Device scan failed: ${errorText(e)}`)
		} finally {
			this.scanning = false
		}
	}

	private async activate(device: XencelabsQuickKeys): Promise<void> {
		const session = ++this.session
		this.current = device
		device.on('down', (key) => this.engine.keyDown(key))
		device.on('up', (key) => this.engine.keyUp(key))
		device.on('wheel', (e) => this.engine.wheel(e === WheelEvent.Right ? 1 : -1))
		device.on('battery', (percent) => this.engine.setBattery(percent))
		device.on('error', (e) => this.engine.log(`Device error: ${errorText(e)}`))
		await device.startData()
		// It may have disconnected (and even reconnected) while its data stream was starting
		if (session !== this.session || this.current !== device) return
		this.engine.attachDevice(device)
	}

	private deactivate(device: XencelabsQuickKeys): void {
		this.session++
		device.removeAllListeners()
		// Removes the HID data listener startData() added; the object may be reused on wake
		device.stopData().catch(() => undefined)
		if (this.current === device) this.current = null
	}
}

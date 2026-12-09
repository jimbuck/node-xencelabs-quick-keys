import { WheelEvent, XencelabsQuickKeys, XencelabsQuickKeysManager } from '@xencelabs-quick-keys/node'
import type { Engine } from './engine/engine'
import { errorText } from './engine/engine'

const SCAN_INTERVAL_MS = 2000

/**
 * Finds the Quick Keys (wired, or through the wireless dongle), forwards its input
 * to the engine and hands it to the engine for display updates.
 *
 * The upstream manager handles the dongle: it emits `connect` each time the
 * remote wakes or pairs, and `disconnect` when it sleeps or is unplugged. Each
 * `connect` makes the engine rewrite every label, since the remote forgets them.
 */
export class DeviceService {
	private readonly manager = new XencelabsQuickKeysManager()
	private current: XencelabsQuickKeys | null = null
	private timer: NodeJS.Timeout | null = null
	private scanning = false

	constructor(private readonly engine: Engine) {
		this.manager.on('connect', (device) => {
			this.onConnect(device).catch((e) => this.engine.log(`Device setup failed: ${errorText(e)}`))
		})
		this.manager.on('disconnect', (device) => {
			if (device !== this.current) return
			this.current.removeAllListeners()
			this.current = null
			this.engine.detachDevice()
		})
		this.manager.on('error', (e) => this.engine.log(`Device error: ${errorText(e)}`))
	}

	start(): void {
		void this.scan()
		this.timer = setInterval(() => void this.scan(), SCAN_INTERVAL_MS)
	}

	async stop(): Promise<void> {
		if (this.timer) clearInterval(this.timer)
		this.timer = null
		this.engine.releaseAll()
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

	private async onConnect(device: XencelabsQuickKeys): Promise<void> {
		if (this.current) {
			this.engine.log('A second Quick Keys connected; only the first one is used')
			return
		}
		this.current = device
		device.on('down', (key) => this.engine.keyDown(key))
		device.on('up', (key) => this.engine.keyUp(key))
		device.on('wheel', (e) => this.engine.wheel(e === WheelEvent.Right ? 1 : -1))
		device.on('battery', (percent) => this.engine.setBattery(percent))
		device.on('error', (e) => this.engine.log(`Device error: ${errorText(e)}`))
		await device.startData()
		this.engine.attachDevice(device)
	}
}

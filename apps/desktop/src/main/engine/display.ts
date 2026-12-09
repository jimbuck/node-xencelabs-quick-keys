import {
	XencelabsQuickKeysDisplayBrightness,
	XencelabsQuickKeysDisplayOrientation,
	XencelabsQuickKeysWheelSpeed,
} from '@xencelabs-quick-keys/core'
import type { Config } from '../config/schema'

/** The subset of the device API that DisplaySync writes to */
export interface DisplayDevice {
	setKeyText(keyIndex: number, text: string): Promise<void>
	setWheelColor(r: number, g: number, b: number): Promise<void>
	showOverlayText(duration: number, text: string): Promise<void>
	setDisplayBrightness(brightness: XencelabsQuickKeysDisplayBrightness): Promise<void>
	setDisplayOrientation(orientation: XencelabsQuickKeysDisplayOrientation): Promise<void>
	setWheelSpeed(speed: XencelabsQuickKeysWheelSpeed): Promise<void>
	setSleepTimeout(minutes: number): Promise<void>
}

export interface DisplayModel {
	/** Labels by raw device key index 0..7 */
	labels: string[]
	color: string
	settings: Config['device']
}

const BRIGHTNESS: Record<Config['device']['brightness'], XencelabsQuickKeysDisplayBrightness> = {
	off: XencelabsQuickKeysDisplayBrightness.Off,
	low: XencelabsQuickKeysDisplayBrightness.Low,
	medium: XencelabsQuickKeysDisplayBrightness.Medium,
	full: XencelabsQuickKeysDisplayBrightness.Full,
}

const ORIENTATION: Record<Config['device']['orientation'], XencelabsQuickKeysDisplayOrientation> = {
	0: XencelabsQuickKeysDisplayOrientation.Rotate0,
	90: XencelabsQuickKeysDisplayOrientation.Rotate90,
	180: XencelabsQuickKeysDisplayOrientation.Rotate180,
	270: XencelabsQuickKeysDisplayOrientation.Rotate270,
}

export function hexToRgb(hex: string): [number, number, number] {
	const n = parseInt(hex.replace('#', ''), 16)
	return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]
}

function settingsKey(s: Config['device']): string {
	return `${s.brightness}|${s.orientation}|${s.wheelSpeed}|${s.sleepMinutes}`
}

/**
 * Pushes a DisplayModel to the device, sending only what changed since the last
 * successful write. Writes are serialized; if several updates arrive while a write
 * is in flight, only the newest is applied afterwards. This keeps rapid
 * app-switching from rippling eight label writes per switch over the slow
 * wireless link.
 */
export class DisplaySync {
	private sentLabels: Array<string | null> = new Array(8).fill(null)
	private sentColor: string | null = null
	private sentSettings: string | null = null

	private pending: DisplayModel | null = null
	private running: Promise<void> | null = null

	constructor(private readonly device: DisplayDevice, private readonly onError: (err: unknown) => void) {}

	/** Forget what was sent, so the next apply rewrites everything (after a reconnect or wake) */
	invalidate(): void {
		this.sentLabels.fill(null)
		this.sentColor = null
		this.sentSettings = null
	}

	apply(model: DisplayModel): Promise<void> {
		this.pending = model
		// drain() clears `running` itself, in the same step as its final `pending` check,
		// so an apply() can never land in a gap where it is queued but nothing drains it
		if (!this.running) this.running = this.drain()
		return this.running
	}

	/** Resolves when all queued writes are done */
	async idle(): Promise<void> {
		while (this.running) await this.running
	}

	async overlay(seconds: number, text: string): Promise<void> {
		try {
			await this.device.showOverlayText(seconds, text.slice(0, 32))
		} catch (e) {
			this.onError(e)
		}
	}

	private async drain(): Promise<void> {
		try {
			while (this.pending) {
				const model = this.pending
				this.pending = null
				try {
					await this.write(model)
				} catch (e) {
					// Something failed mid-write: resend everything next time
					this.invalidate()
					this.onError(e)
				}
			}
		} finally {
			this.running = null
		}
	}

	private async write(model: DisplayModel): Promise<void> {
		const s = model.settings
		const sk = settingsKey(s)
		if (this.sentSettings !== sk) {
			await this.device.setDisplayBrightness(BRIGHTNESS[s.brightness])
			await this.device.setDisplayOrientation(ORIENTATION[s.orientation])
			// The device counts 1 as fastest and 5 as slowest; config uses 1 = slowest
			await this.device.setWheelSpeed((6 - s.wheelSpeed) as XencelabsQuickKeysWheelSpeed)
			await this.device.setSleepTimeout(s.sleepMinutes)
			this.sentSettings = sk
		}
		for (let i = 0; i < 8; i++) {
			// Stop early if a newer model is waiting; it will be written next
			if (this.pending) return
			const text = (model.labels[i] ?? '').slice(0, 8)
			if (this.sentLabels[i] !== text) {
				await this.device.setKeyText(i, text)
				this.sentLabels[i] = text
			}
		}
		if (this.sentColor !== model.color) {
			const [r, g, b] = hexToRgb(model.color)
			await this.device.setWheelColor(r, g, b)
			this.sentColor = model.color
		}
	}
}

import { EventEmitter } from 'events'
import type { EngineState, WindowContext } from '../../shared/types'
import type { Action, Binding, Config, ExternalAction, WheelMode } from '../config/schema'
import { DisplayDevice, DisplayModel, DisplaySync } from './display'
import { FALLBACK_ID, findProfileById, isIgnored, ResolvedProfile, resolveProfile } from './profiles'

export type HoldAction = Extract<Action, { type: 'hold' }>

/** Where the engine sends anything that touches the OS */
export interface ActionSink {
	/** Perform a one-shot action (key combo, text, launch...) */
	run(action: ExternalAction): Promise<void>
	/** Press and keep holding the keys of a hold action */
	press(action: HoldAction): Promise<void>
	/** Release the keys of a hold action */
	release(action: HoldAction): Promise<void>
	/** Tap a combo `times` times */
	tapCombo(combo: string, times: number): Promise<void>
	/** Scroll by notches. +dy = down, +dx = right */
	scroll(dx: number, dy: number): Promise<void>
	/** Wait for in-flight presses, then release every key still held (shutdown) */
	releaseAll(): Promise<void>
}

export interface EngineOptions {
	sink: ActionSink
	/** PID of this app, so focusing our own window never switches profiles */
	ownPid?: number
	/** Delay before acting on a focus change, so alt-tabbing does not flicker the device */
	contextDebounceMs?: number
	/** Window over which wheel ticks are combined into one action */
	wheelBatchMs?: number
	now?: () => number
}

type PressRecord =
	| { kind: 'hold'; action: HoldAction }
	| { kind: 'tap' }
	| { kind: 'button'; origin: string; tap?: Action; hold?: Action; timer: NodeJS.Timeout | null; fired: boolean }

const LOG_LIMIT = 200

export class Engine extends EventEmitter {
	private config: Config
	private configPath = ''
	private configErrors: string[] = []
	private configLoadedAt: number | null = null

	private display: DisplaySync | null = null
	private connected = false
	private battery: number | null = null
	private lastKey: number | null = null
	private lastEvent: string | null = null
	/** Counts key presses, so the status window can flash taps shorter than its refresh */
	private keySeq = 0
	/** Net dial ticks since start (+ = clockwise), so the status window can turn its dial */
	private wheelTicks = 0
	/** Raw indexes of keys that are physically down right now */
	private readonly down = new Set<number>()

	private context: WindowContext | null = null
	private contextTimer: NodeJS.Timeout | null = null
	private active: ResolvedProfile
	private pinned = false
	private readonly pageBy = new Map<string, number>()
	private readonly wheelBy = new Map<string, number>()

	private readonly pressed = new Map<number, PressRecord>()
	private wheelPending = 0
	private wheelTimer: NodeJS.Timeout | null = null
	private tickTimes: number[] = []

	private queue: Promise<void> = Promise.resolve()
	private stopping = false
	private readonly logLines: string[] = []
	private platformInfo: EngineState['platform'] = { input: 'none', window: 'none', warnings: [] }

	private readonly sink: ActionSink
	private readonly ownPid: number | undefined
	private readonly contextDebounceMs: number
	private readonly wheelBatchMs: number
	private readonly now: () => number

	constructor(config: Config, options: EngineOptions) {
		super()
		this.config = config
		this.sink = options.sink
		this.ownPid = options.ownPid
		this.contextDebounceMs = options.contextDebounceMs ?? 150
		this.wheelBatchMs = options.wheelBatchMs ?? 15
		this.now = options.now ?? Date.now
		this.active = resolveProfile(config, null)
	}

	/* ------------------------------------------------------------ config */

	setConfig(config: Config, path?: string): void {
		this.config = config
		if (path !== undefined) this.configPath = path
		this.configErrors = []
		this.configLoadedAt = this.now()

		// Keep a pinned profile if it still exists, otherwise re-resolve
		const keep = this.pinned ? findProfileById(config, this.active.id) : null
		if (!keep) this.pinned = false
		this.active = keep ?? resolveProfile(config, this.context && !this.shouldIgnore(this.context) ? this.context : null)
		this.log(`Config loaded (${config.apps.length} app profiles)`)
		this.refresh()
	}

	setConfigErrors(errors: string[], path?: string): void {
		if (path !== undefined) this.configPath = path
		this.configErrors = errors
		this.log(`Config has ${errors.length} error(s); keeping the previous config`)
		this.emitState()
	}

	setPlatformInfo(info: EngineState['platform']): void {
		this.platformInfo = info
		for (const w of info.warnings) this.log(`Warning: ${w}`)
		this.emitState()
	}

	/* ------------------------------------------------------------ device */

	attachDevice(device: DisplayDevice): void {
		this.display = new DisplaySync(device, (e) => this.log(`Device write failed: ${errorText(e)}`))
		this.connected = true
		this.log('Device connected')
		this.refresh()
	}

	detachDevice(): void {
		this.display = null
		this.connected = false
		this.battery = null
		this.down.clear()
		this.releaseAll()
		this.log('Device disconnected')
		this.emitState()
	}

	setBattery(percent: number): void {
		this.battery = percent
		this.emitState()
	}

	/** Wait for pending display writes (tests, shutdown) */
	async flushDisplay(): Promise<void> {
		await this.display?.idle()
	}

	/* ----------------------------------------------------------- context */

	setContext(ctx: WindowContext | null): void {
		// Remember the last real app: no focused window (UAC prompt, lock screen, mid
		// alt-tab), our own status window and ignored processes never replace it. This
		// keeps the profile, Reload and "Copy match rule" tied to the app you were using.
		if (!ctx || this.shouldIgnore(ctx)) return
		const same =
			ctx === this.context ||
			(ctx && this.context && ctx.pid === this.context.pid && ctx.title === this.context.title && ctx.path === this.context.path)
		if (same) return
		this.context = ctx
		this.emitState()
		if (this.contextTimer) clearTimeout(this.contextTimer)
		this.contextTimer = setTimeout(() => {
			this.contextTimer = null
			this.applyContext()
		}, this.contextDebounceMs)
	}

	private shouldIgnore(ctx: WindowContext): boolean {
		return (this.ownPid !== undefined && ctx.pid === this.ownPid) || isIgnored(this.config, ctx)
	}

	private applyContext(): void {
		if (this.pinned) return
		const ctx = this.context
		if (!ctx || this.shouldIgnore(ctx)) return
		const next = resolveProfile(this.config, ctx)
		if (next.id === this.active.id) return
		this.active = next
		this.log(`Profile: ${next.name} (${ctx.process || 'unknown process'})`)
		if (this.config.overlay.onProfileChange) this.overlay(next.name)
		this.refresh()
	}

	togglePin(): void {
		this.pinned = !this.pinned
		this.log(this.pinned ? `Pinned profile ${this.active.name}` : 'Unpinned profile')
		this.overlay(this.pinned ? `Pinned: ${this.active.name}` : 'Unpinned')
		if (!this.pinned) this.applyContext()
		this.refresh()
	}

	/** Switch the active profile's page from the status window (0-based) */
	selectPage(index: number): void {
		if (this.stopping || !Number.isInteger(index)) return
		this.setPage(index + 1, this.active.id)
	}

	/** Switch the active profile's wheel mode from the status window (0-based) */
	selectWheelMode(index: number): void {
		if (this.stopping || !Number.isInteger(index)) return
		this.setWheelMode(index + 1, this.active.id)
	}

	/* ------------------------------------------------------------- input */

	keyDown(index: number): void {
		if (this.stopping) return
		const existing = this.pressed.get(index)
		if (existing) this.keyUp(index) // missed an up event; clean up first
		this.lastKey = index
		this.lastEvent = `key ${index} down`
		this.keySeq++
		this.down.add(index)

		const binding = this.bindingFor(index)
		if (binding !== undefined) {
			if (!binding) {
				this.emitState()
				return
			}
			const action = binding.action
			if (action.type === 'hold') {
				this.pressed.set(index, { kind: 'hold', action })
				this.enqueue(() => this.sink.press(action))
			} else {
				this.pressed.set(index, { kind: 'tap' })
				const origin = this.active.id
				this.enqueue(() => this.runAction(action, origin))
			}
			this.emitState()
			return
		}

		const button = this.config.buttons[String(index)]
		if (button && (button.tap || button.hold)) {
			const origin = this.active.id
			const record: PressRecord = { kind: 'button', origin, tap: button.tap, hold: button.hold, timer: null, fired: false }
			if (button.hold) {
				record.timer = setTimeout(() => {
					record.timer = null
					record.fired = true
					const hold = button.hold as Action
					this.enqueue(() => this.runAction(hold, origin))
				}, this.config.device.longPressMs)
			} else if (button.tap) {
				// No hold action: fire immediately for snappier response
				record.fired = true
				const tap = this.buttonTap(button.tap, origin)
				this.enqueue(() => this.runAction(tap, origin))
			}
			this.pressed.set(index, record)
		}
		this.emitState()
	}

	keyUp(index: number): void {
		if (this.stopping) return
		this.lastEvent = `key ${index} up`
		this.down.delete(index)
		const record = this.pressed.get(index)
		this.pressed.delete(index)
		if (record?.kind === 'hold') {
			const action = record.action
			this.enqueue(() => this.sink.release(action))
		} else if (record?.kind === 'button') {
			if (record.timer) clearTimeout(record.timer)
			if (!record.fired && record.tap) {
				const origin = record.origin
				const tap = this.buttonTap(record.tap, origin)
				this.enqueue(() => this.runAction(tap, origin))
			}
		}
		this.emitState()
	}

	/** +1 = clockwise ("right"), -1 = counter-clockwise ("left") */
	wheel(direction: 1 | -1): void {
		if (this.stopping) return
		this.lastEvent = `wheel ${direction > 0 ? 'right' : 'left'}`
		this.wheelTicks += direction
		this.wheelPending += direction
		const now = this.now()
		this.tickTimes.push(now)
		this.tickTimes = this.tickTimes.filter((t) => now - t <= 200)
		if (!this.wheelTimer) {
			this.wheelTimer = setTimeout(() => {
				this.wheelTimer = null
				this.flushWheel()
			}, this.wheelBatchMs)
		}
	}

	private flushWheel(): void {
		const net = this.wheelPending
		this.wheelPending = 0
		if (net === 0) return
		const mode = this.currentWheelMode()
		const mult = mode.accel ? accelMultiplier(this.tickTimes.length) : 1
		const dir = mode.invert ? -net : net
		if (mode.left !== undefined && mode.right !== undefined) {
			const combo = dir > 0 ? mode.right : mode.left
			const times = Math.abs(dir) * mult
			this.enqueue(() => this.sink.tapCombo(combo, times))
		} else {
			const amount = dir * mode.step * mult
			this.enqueue(() => (mode.horizontal ? this.sink.scroll(amount, 0) : this.sink.scroll(0, amount)))
		}
		this.emitState()
	}

	/** Release anything still held (device unplugged mid-press, app quitting) */
	releaseAll(): void {
		for (const [index, record] of this.pressed) {
			if (record.kind === 'hold') {
				const action = record.action
				this.enqueue(() => this.sink.release(action))
			} else if (record.kind === 'button' && record.timer) {
				clearTimeout(record.timer)
			}
			this.pressed.delete(index)
		}
	}

	/**
	 * Stop for quitting: ignore further input, skip queued actions, and release
	 * held keys right away instead of behind any queued action (e.g. a `multi` delay).
	 */
	async shutdown(): Promise<void> {
		this.stopping = true
		if (this.wheelTimer) clearTimeout(this.wheelTimer)
		if (this.contextTimer) clearTimeout(this.contextTimer)
		for (const record of this.pressed.values()) {
			if (record.kind === 'button' && record.timer) clearTimeout(record.timer)
		}
		this.pressed.clear()
		// The sink knows every key that is really down, including holds whose release
		// is still queued behind a delayed action and presses that are still in flight
		try {
			await this.sink.releaseAll()
		} catch (e) {
			this.log(`Release failed: ${errorText(e)}`)
		}
	}

	/** Resolves when queued actions have run (tests, shutdown) */
	async drain(): Promise<void> {
		let q
		do {
			q = this.queue
			await q
		} while (q !== this.queue)
	}

	/* ------------------------------------------------------------ layout */

	/** undefined = not a labeled key; null = labeled key with nothing bound */
	private bindingFor(index: number): Binding | null | undefined {
		const g = this.config.device.globalRow.indexOf(index)
		if (g >= 0) return this.config.global.keys[g]
		const a = this.config.device.appRow.indexOf(index)
		if (a >= 0) return this.currentPage().keys[a]
		return undefined
	}

	private pageIndexOf(p: ResolvedProfile): number {
		return Math.min(this.pageBy.get(p.id) ?? 0, p.profile.pages.length - 1)
	}

	private wheelModesOf(p: ResolvedProfile): WheelMode[] {
		return p.profile.wheel ?? this.config.wheel
	}

	private wheelIndexOf(p: ResolvedProfile): number {
		return Math.min(this.wheelBy.get(p.id) ?? 0, this.wheelModesOf(p).length - 1)
	}

	private currentPageIndex(): number {
		return this.pageIndexOf(this.active)
	}

	private currentPage() {
		return this.active.profile.pages[this.currentPageIndex()]
	}

	private wheelModes(): WheelMode[] {
		return this.wheelModesOf(this.active)
	}

	private currentWheelIndex(): number {
		return this.wheelIndexOf(this.active)
	}

	private currentWheelMode(): WheelMode {
		return this.wheelModes()[this.currentWheelIndex()]
	}

	/**
	 * A button tap that pages through an app with only one page switches the
	 * wheel mode instead, so the dial button is never dead.
	 */
	private buttonTap(action: Action, originId: string): Action {
		// Judge by the profile the press started in, which is also the one the action applies to
		const p = this.originProfile(originId)
		if (p && action.type === 'page' && typeof action.to === 'string' && p.profile.pages.length === 1) {
			if (this.wheelModesOf(p).length > 1) return { type: 'wheelMode', to: action.to }
		}
		return action
	}

	/**
	 * Page and wheel-mode changes apply to the profile whose key started them, even if
	 * focus moved to another app while the action waited in the queue.
	 */
	private originProfile(originId: string): ResolvedProfile | null {
		return originId === this.active.id ? this.active : findProfileById(this.config, originId)
	}

	private setPage(to: 'next' | 'prev' | number, originId: string): void {
		const p = this.originProfile(originId)
		if (!p) return
		const count = p.profile.pages.length
		const next = navigate(this.pageIndexOf(p), count, to)
		if (next === null) return
		this.pageBy.set(p.id, next)
		if (p.id !== this.active.id) return
		if (this.config.overlay.onPageChange && count > 1) {
			const page = p.profile.pages[next]
			this.overlay(`${p.name} ${next + 1}/${count}${page.name ? ` ${page.name}` : ''}`)
		}
		this.refresh()
	}

	private setWheelMode(to: 'next' | 'prev' | number, originId: string): void {
		const p = this.originProfile(originId)
		if (!p) return
		const modes = this.wheelModesOf(p)
		const next = navigate(this.wheelIndexOf(p), modes.length, to)
		if (next === null) return
		this.wheelBy.set(p.id, next)
		if (p.id !== this.active.id) return
		if (this.config.overlay.onWheelModeChange && modes.length > 1) this.overlay(`Wheel: ${modes[next].name}`)
		this.refresh()
	}

	private async runAction(action: Action, originId: string): Promise<void> {
		if (this.stopping) return
		switch (action.type) {
			case 'page':
				return this.setPage(action.to, originId)
			case 'wheelMode':
				return this.setWheelMode(action.to, originId)
			case 'pin':
				return this.togglePin()
			case 'none':
				return
			case 'multi':
				for (let i = 0; i < action.actions.length; i++) {
					if (i > 0 && action.delayMs) await sleep(action.delayMs)
					await this.runAction(action.actions[i], originId)
				}
				return
			default:
				return this.sink.run(action)
		}
	}

	private enqueue(fn: () => Promise<void> | void): void {
		this.queue = this.queue
			.then(() => (this.stopping ? undefined : fn()))
			.catch((e) => this.log(`Action failed: ${errorText(e)}`))
	}

	/* ----------------------------------------------------------- display */

	private displayModel(): DisplayModel {
		const labels = new Array<string>(8).fill('')
		const { globalRow, appRow } = this.config.device
		const page = this.currentPage()
		globalRow.forEach((keyIndex, i) => {
			labels[keyIndex] = this.config.global.keys[i]?.label ?? ''
		})
		appRow.forEach((keyIndex, i) => {
			labels[keyIndex] = page.keys[i]?.label ?? ''
		})
		return {
			labels,
			color: this.active.profile.color ?? this.config.device.color,
			settings: this.config.device,
		}
	}

	private refresh(): void {
		if (this.display) void this.display.apply(this.displayModel())
		this.emitState()
	}

	private overlay(text: string): void {
		if (this.display) void this.display.overlay(this.config.overlay.seconds, text)
	}

	/* ------------------------------------------------------------- state */

	log(message: string): void {
		const time = new Date(this.now()).toLocaleTimeString()
		this.logLines.push(`${time}  ${message}`)
		if (this.logLines.length > LOG_LIMIT) this.logLines.splice(0, this.logLines.length - LOG_LIMIT)
		this.emit('log', message)
		this.emitState()
	}

	getState(): EngineState {
		const page = this.currentPage()
		const modes = this.wheelModes()
		return {
			device: {
				connected: this.connected,
				battery: this.battery,
				lastKey: this.lastKey,
				lastEvent: this.lastEvent,
				keySeq: this.keySeq,
				held: [...this.down],
				wheelTicks: this.wheelTicks,
			},
			context: this.context,
			profile: {
				id: this.active.id,
				name: this.active.name,
				color: this.active.profile.color ?? this.config.device.color,
				page: this.currentPageIndex(),
				pageCount: this.active.profile.pages.length,
				pageName: page.name ?? null,
				pages: this.active.profile.pages.map((p) => p.name ?? null),
				wheelMode: this.currentWheelMode().name,
				wheelModeIndex: this.currentWheelIndex(),
				wheelModeCount: modes.length,
				wheelModes: modes.map((m) => m.name),
				isFallback: this.isFallback,
				pinned: this.pinned,
			},
			labels: this.displayModel().labels,
			globalRow: [...this.config.device.globalRow],
			appRow: [...this.config.device.appRow],
			config: { path: this.configPath, errors: [...this.configErrors], loadedAt: this.configLoadedAt },
			platform: this.platformInfo,
			log: [...this.logLines],
		}
	}

	get activeProfileId(): string {
		return this.active.id
	}

	get isFallback(): boolean {
		return this.active.id === FALLBACK_ID
	}

	private emitState(): void {
		this.emit('state')
	}
}

function navigate(current: number, count: number, to: 'next' | 'prev' | number): number | null {
	if (count <= 0) return null
	let next: number
	if (to === 'next') next = (current + 1) % count
	else if (to === 'prev') next = (current - 1 + count) % count
	else next = to - 1
	if (next < 0 || next >= count || next === current) return null
	return next
}

/** Ticks seen in the last 200ms -> speed multiplier */
export function accelMultiplier(recentTicks: number): number {
	if (recentTicks >= 12) return 4
	if (recentTicks >= 8) return 3
	if (recentTicks >= 4) return 2
	return 1
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms))
}

export function errorText(e: unknown): string {
	return e instanceof Error ? e.message : String(e)
}

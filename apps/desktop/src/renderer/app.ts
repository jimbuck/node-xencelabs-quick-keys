import type { EngineState, StatusApi } from '../shared/types'

declare global {
	interface Window {
		quickkeys: StatusApi
	}
}

const api = window.quickkeys

function el<T extends HTMLElement = HTMLElement>(id: string): T {
	const e = document.getElementById(id)
	if (!e) throw new Error(`Missing #${id}`)
	return e as T
}

function setText(target: string | HTMLElement, text: string): void {
	const e = typeof target === 'string' ? el(target) : target
	if (e.textContent !== text) e.textContent = text
}

const FLASH_MS = 220

let current: EngineState | null = null
/** Last key-press counter seen, so a tap shorter than one refresh still lights its key */
let seenKeySeq: number | null = null
let flashIndex: number | null = null
let flashTimer: number | undefined
let toastTimer: number | undefined

/* ------------------------------------------------------------- device */

/** Physical keycaps: blank, with the raw key number engraved small */
function renderCaps(container: HTMLElement, indexes: number[], lit: (index: number) => boolean): void {
	while (container.children.length > indexes.length) container.lastElementChild?.remove()
	while (container.children.length < indexes.length) {
		const cap = document.createElement('div')
		cap.className = 'cap'
		cap.appendChild(document.createElement('i'))
		container.appendChild(cap)
	}
	indexes.forEach((idx, i) => {
		const cap = container.children[i] as HTMLElement
		setText(cap.firstElementChild as HTMLElement, String(idx))
		cap.classList.toggle('lit', lit(idx))
	})
}

/** One row of the device's screen strip */
function renderScreenRow(
	container: HTMLElement,
	indexes: number[],
	labels: string[],
	lit: (index: number) => boolean
): void {
	while (container.children.length > indexes.length) container.lastElementChild?.remove()
	while (container.children.length < indexes.length) {
		const cell = document.createElement('span')
		cell.className = 'oled-cell'
		container.appendChild(cell)
	}
	indexes.forEach((idx, i) => {
		const cell = container.children[i] as HTMLElement
		setText(cell, labels[idx] ?? '')
		cell.classList.toggle('lit', lit(idx))
	})
}

/** A row of choices (pages, dial modes). Rebuilt only when the list itself changes. */
function renderSegments(
	container: HTMLElement,
	names: string[],
	active: number,
	onSelect: (index: number) => void
): void {
	const signature = names.join('\u0000')
	if (container.dataset.signature !== signature) {
		container.dataset.signature = signature
		container.replaceChildren(
			...names.map((name, i) => {
				const button = document.createElement('button')
				button.type = 'button'
				button.className = 'segment'
				button.textContent = name
				button.addEventListener('click', () => onSelect(i))
				return button
			})
		)
	}
	container.classList.toggle('single', names.length < 2)
	Array.from(container.children).forEach((child, i) => {
		const button = child as HTMLButtonElement
		button.classList.toggle('active', i === active)
		button.setAttribute('aria-pressed', String(i === active))
		button.disabled = names.length < 2
	})
}

function renderDevice(s: EngineState): void {
	// Light a key while it is held, and briefly after a quick tap
	if (seenKeySeq !== null && s.device.keySeq !== seenKeySeq && s.device.lastKey !== null) {
		flashIndex = s.device.lastKey
		window.clearTimeout(flashTimer)
		flashTimer = window.setTimeout(() => {
			flashIndex = null
			if (current) renderDevice(current)
		}, FLASH_MS)
	}
	seenKeySeq = s.device.keySeq
	const lit = (index: number): boolean => index === flashIndex || s.device.held.includes(index)

	renderCaps(el('caps-global'), s.globalRow, lit)
	renderCaps(el('caps-app'), s.appRow, lit)
	renderScreenRow(el('row-global'), s.globalRow, s.labels, lit)
	renderScreenRow(el('row-app'), s.appRow, s.labels, lit)
	for (const extra of Array.from(document.querySelectorAll<HTMLElement>('[data-index]'))) {
		extra.classList.toggle('lit', lit(Number(extra.dataset.index)))
	}

	el('device').classList.toggle('offline', !s.device.connected)
	el('offline-note').hidden = s.device.connected
	// The knob turns with the real dial: 24 steps to a full turn
	el('dial-knob').style.setProperty('--turn', `${s.device.wheelTicks * 15}deg`)

	const lastKey = el('last-key')
	lastKey.hidden = s.device.lastKey === null
	if (s.device.lastKey !== null) setText(lastKey, `Last key pressed: ${s.device.lastKey}`)
	lastKey.classList.toggle('flash', flashIndex !== null)
}

/* --------------------------------------------------------------- page */

function render(s: EngineState): void {
	current = s
	const p = s.profile
	document.documentElement.style.setProperty('--profile', p.color)

	// Top bar
	const chip = el('device-chip')
	chip.classList.toggle('ok', s.device.connected)
	setText('device-text', s.device.connected ? 'Connected' : 'Searching for device')
	const battery = el('battery')
	battery.hidden = s.device.battery === null
	if (s.device.battery !== null) {
		const percent = Math.max(0, Math.min(100, s.device.battery))
		el('battery-fill').style.setProperty('--level', `${percent}%`)
		battery.classList.toggle('low', percent <= 15)
		setText('battery-text', `${percent}%`)
	}

	// Stage
	setText('profile-name', p.name)
	setText('profile-eyebrow', p.pinned ? 'Pinned profile' : p.isFallback ? 'Default profile' : 'Active profile')
	const pin = el('pin-btn')
	pin.classList.toggle('active', p.pinned)
	pin.setAttribute('aria-pressed', String(p.pinned))
	setText('pin-text', p.pinned ? 'Pinned' : 'Pin profile')
	pin.title = p.pinned
		? 'Unpin to follow the focused app again'
		: 'Keep this profile even when you switch to another app'
	setText('app-tag-text', p.pinned ? `Pinned to ${p.name}` : p.isFallback ? 'No app profile matched' : p.name)

	renderDevice(s)
	renderSegments(
		el('pages'),
		p.pages.map((name, i) => name || String(i + 1)),
		p.page,
		(i) => void api.selectPage(i)
	)
	renderSegments(el('wheel-modes'), p.wheelModes, p.wheelModeIndex, (i) => void api.selectWheelMode(i))

	// Focused window
	const name = s.context?.process ?? ''
	setText('app-avatar', (name.match(/[a-z0-9]/i)?.[0] ?? '?').toUpperCase())
	el('app-avatar').classList.toggle('empty', !name)
	setText('ctx-process', name || 'No window detected')
	setText('ctx-title', s.context?.title || (name ? 'Untitled window' : 'Click on any app to see it here'))
	setText('ctx-path', s.context?.path ?? '')
	el('ctx-path').hidden = !s.context?.path
	el<HTMLButtonElement>('copy-rule').disabled = !name
	const badge = el('match-badge')
	badge.hidden = !name
	badge.classList.toggle('matched', !p.isFallback)
	setText(badge, p.pinned ? `Pinned: ${p.name}` : p.isFallback ? 'No profile yet' : `Profile: ${p.name}`)

	// Configuration
	const broken = s.config.errors.length > 0
	el('config-status').classList.toggle('error', broken)
	const loaded = s.config.loadedAt
		? new Date(s.config.loadedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
		: null
	setText(
		'config-status-text',
		broken
			? `${s.config.errors.length === 1 ? '1 problem' : `${s.config.errors.length} problems`} found. The last working version is still active.`
			: loaded
				? `Up to date. Loaded at ${loaded}.`
				: 'Using the built-in defaults.'
	)
	const errors = el('config-errors')
	errors.hidden = !broken
	const errorSignature = s.config.errors.join('\u0000')
	if (errors.dataset.signature !== errorSignature) {
		errors.dataset.signature = errorSignature
		errors.replaceChildren(
			...s.config.errors.map((text) => {
				// "global.keys[1].label: Labels can be..." -> location + message
				const split = text.match(/^([^\s:]+):\s+(.*)$/s)
				const li = document.createElement('li')
				if (split) {
					const where = document.createElement('code')
					where.textContent = split[1]
					li.append(where, split[2])
				} else {
					li.textContent = text
				}
				return li
			})
		)
	}
	setText('config-path', s.config.path)

	// System
	setText('platform-input', s.platform.input)
	setText('platform-window', s.platform.window)
	const warnings = el('platform-warnings')
	const warningSignature = s.platform.warnings.join('\u0000')
	if (warnings.dataset.signature !== warningSignature) {
		warnings.dataset.signature = warningSignature
		warnings.replaceChildren(
			...s.platform.warnings.map((text) => {
				const li = document.createElement('li')
				li.textContent = text
				return li
			})
		)
	}

	// Activity
	const log = el('log')
	const logSignature = `${s.log.length}:${s.log[s.log.length - 1] ?? ''}`
	if (log.dataset.signature !== logSignature) {
		log.dataset.signature = logSignature
		const atBottom = log.scrollTop + log.clientHeight >= log.scrollHeight - 8
		log.replaceChildren(
			...s.log.map((line) => {
				// Lines are "<time>  <message>"
				const cut = line.indexOf('  ')
				const row = document.createElement('div')
				row.className = 'log-row'
				const time = document.createElement('time')
				time.textContent = cut > 0 ? line.slice(0, cut) : ''
				const message = document.createElement('span')
				message.textContent = cut > 0 ? line.slice(cut + 2) : line
				if (/fail|error|could not|cancelled/i.test(line)) row.classList.add('bad')
				row.append(time, message)
				return row
			})
		)
		if (atBottom) log.scrollTop = log.scrollHeight
	}
	log.classList.toggle('empty', s.log.length === 0)
}

/* ------------------------------------------------------------ actions */

function toast(message: string): void {
	const t = el('toast')
	t.textContent = message
	t.classList.add('show')
	window.clearTimeout(toastTimer)
	toastTimer = window.setTimeout(() => t.classList.remove('show'), 1800)
}

/** A JSON string is always a valid YAML double-quoted scalar, whatever it holds */
function yamlString(s: string): string {
	return JSON.stringify(s)
}

function matchRule(s: EngineState): string {
	const name = s.context?.process ?? ''
	const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'app'
	return [
		`  - id: ${yamlString(id)}`,
		`    name: ${yamlString(name.slice(0, 32))}`,
		`    match: { process: [${yamlString(name)}] }`,
		`    keys:`,
		`      - { label: Example, keys: Ctrl+S }`,
		`      - null`,
		`      - null`,
		`      - null`,
		'',
	].join('\n')
}

el('copy-rule').addEventListener('click', async () => {
	if (!current?.context) return
	try {
		await navigator.clipboard.writeText(matchRule(current))
		toast('Match rule copied. Paste it under "apps:" in the config.')
	} catch {
		toast('Could not copy to the clipboard')
	}
})
el('pin-btn').addEventListener('click', () => void api.togglePin())
el('edit-config').addEventListener('click', () => void api.openConfig())
el('open-folder').addEventListener('click', () => void api.openConfigFolder())
el('reload-config').addEventListener('click', async () => {
	await api.reloadConfig()
	const s = await api.getState()
	toast(s.config.errors.length ? 'The config has problems, see the list' : 'Config reloaded')
})

const resetDialog = el<HTMLDialogElement>('reset-dialog')
el('reset-config').addEventListener('click', () => resetDialog.showModal())
el('reset-cancel').addEventListener('click', () => resetDialog.close())
el('reset-confirm').addEventListener('click', async () => {
	resetDialog.close()
	await api.resetConfig()
	// The reset is cancelled if the old file could not be backed up; Activity says why
	const s = await api.getState()
	const last = s.log[s.log.length - 1] ?? ''
	toast(/cancelled/i.test(last) ? 'Reset cancelled, see Activity' : 'Config reset to default')
})
// Clicking the dimmed area around the dialog closes it
resetDialog.addEventListener('click', (e) => {
	if (e.target === resetDialog) resetDialog.close()
})

api.onState(render)
void api.getState().then(render)

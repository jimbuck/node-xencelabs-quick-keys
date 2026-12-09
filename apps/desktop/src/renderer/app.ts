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

function setText(id: string, text: string): void {
	const e = el(id)
	if (e.textContent !== text) e.textContent = text
}

let current: EngineState | null = null
let flashTimer: number | undefined

function renderRow(container: HTMLElement, indexes: number[], labels: string[], pressed: number | null): void {
	// Reuse key elements so the CSS flash animation is not interrupted
	while (container.children.length < indexes.length) {
		const key = document.createElement('div')
		key.className = 'key'
		key.innerHTML = '<span class="key-label"></span><span class="key-index"></span>'
		container.appendChild(key)
	}
	indexes.forEach((idx, i) => {
		const key = container.children[i] as HTMLElement
		const label = labels[idx] ?? ''
		;(key.querySelector('.key-label') as HTMLElement).textContent = label || '·'
		;(key.querySelector('.key-index') as HTMLElement).textContent = `#${idx}`
		key.classList.toggle('empty', !label)
		key.classList.toggle('pressed', pressed === idx)
	})
}

function render(s: EngineState): void {
	current = s

	// Header
	const pill = el('device-pill')
	pill.textContent = s.device.connected ? 'Quick Keys connected' : 'Looking for Quick Keys…'
	pill.classList.toggle('ok', s.device.connected)
	const battery = el('battery-pill')
	battery.hidden = s.device.battery === null
	if (s.device.battery !== null) battery.textContent = `Battery ${s.device.battery}%`

	// Device preview
	const down = s.device.lastEvent?.match(/^key (\d+) down$/)
	const pressed = down ? Number(down[1]) : null
	renderRow(el('row-global'), s.globalRow, s.labels, pressed)
	renderRow(el('row-app'), s.appRow, s.labels, pressed)
	const dial = el('dial')
	dial.style.setProperty('--ring', s.profile.color)
	setText('dial-mode', s.profile.wheelMode)
	if (s.device.lastEvent?.startsWith('wheel')) {
		dial.classList.remove('spin-left', 'spin-right')
		void dial.offsetWidth
		dial.classList.add(s.device.lastEvent.endsWith('right') ? 'spin-right' : 'spin-left')
	}

	el('profile-swatch').style.background = s.profile.color
	setText('profile-name', s.profile.name)
	const p = s.profile
	setText(
		'profile-page',
		`page ${p.page + 1}/${p.pageCount}${p.pageName ? ` (${p.pageName})` : ''} · wheel ${p.wheelModeIndex + 1}/${p.wheelModeCount}`
	)
	setText('pin-btn', p.pinned ? 'Unpin profile' : 'Pin profile')
	el('pin-btn').classList.toggle('active', p.pinned)

	if (s.device.lastKey !== null) {
		const lastKey = el('last-key')
		lastKey.textContent = `Last key pressed: #${s.device.lastKey}`
		lastKey.classList.add('flash')
		window.clearTimeout(flashTimer)
		flashTimer = window.setTimeout(() => lastKey.classList.remove('flash'), 400)
	}

	// Focused window
	setText('ctx-process', s.context?.process || '(unknown)')
	setText('ctx-title', s.context?.title || '')
	setText('ctx-path', s.context?.path || '')
	;(el('copy-rule') as HTMLButtonElement).disabled = !s.context?.process

	// Config
	setText('config-path', s.config.path)
	const errors = el('config-errors')
	errors.hidden = s.config.errors.length === 0
	errors.innerHTML = ''
	if (s.config.errors.length) {
		const title = document.createElement('strong')
		title.textContent = 'The config has errors, so the last working version is still active:'
		errors.appendChild(title)
		const list = document.createElement('ul')
		for (const err of s.config.errors) {
			const li = document.createElement('li')
			li.textContent = err
			list.appendChild(li)
		}
		errors.appendChild(list)
	}
	const ok = el('config-ok')
	ok.hidden = s.config.errors.length > 0 || s.config.loadedAt === null
	if (s.config.loadedAt) ok.textContent = `Loaded at ${new Date(s.config.loadedAt).toLocaleTimeString()}`

	// Platform
	setText('platform-input', s.platform.input)
	setText('platform-window', s.platform.window)
	const warnings = el('platform-warnings')
	warnings.innerHTML = ''
	for (const w of s.platform.warnings) {
		const li = document.createElement('li')
		li.textContent = w
		warnings.appendChild(li)
	}

	// Log
	const log = el('log')
	const atBottom = log.scrollTop + log.clientHeight >= log.scrollHeight - 4
	const text = s.log.join('\n')
	if (log.textContent !== text) {
		log.textContent = text
		if (atBottom) log.scrollTop = log.scrollHeight
	}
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
	await navigator.clipboard.writeText(matchRule(current))
	const done = el('copy-done')
	done.hidden = false
	window.setTimeout(() => (done.hidden = true), 1500)
})
el('pin-btn').addEventListener('click', () => void api.togglePin())
el('edit-config').addEventListener('click', () => void api.openConfig())
el('open-folder').addEventListener('click', () => void api.openConfigFolder())
el('reload-config').addEventListener('click', () => void api.reloadConfig())
el('reset-config').addEventListener('click', () => {
	if (window.confirm('Replace your config with the default? Your current file is kept as a .bak copy next to it.')) {
		void api.resetConfig()
	}
})

api.onState(render)
void api.getState().then(render)

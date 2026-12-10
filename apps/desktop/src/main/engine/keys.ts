/**
 * Canonical key names used in config files ("Ctrl+Shift+P", "Left", "MediaPlayPause"...)
 * and their codes on each platform backend.
 *
 * win:  Windows virtual-key code (+ whether it needs KEYEVENTF_EXTENDEDKEY)
 * x11:  X keysym name (resolved with XStringToKeysym)
 * evdev: Linux input event code (used by the ydotool backend on Wayland)
 */
export interface KeyDef {
	name: string
	win: number
	winExtended?: boolean
	x11: string
	evdev: number
	modifier?: boolean
}

const defs: KeyDef[] = [
	{ name: 'Ctrl', win: 0x11, x11: 'Control_L', evdev: 29, modifier: true },
	{ name: 'Shift', win: 0x10, x11: 'Shift_L', evdev: 42, modifier: true },
	{ name: 'Alt', win: 0x12, x11: 'Alt_L', evdev: 56, modifier: true },
	{ name: 'Meta', win: 0x5b, winExtended: true, x11: 'Super_L', evdev: 125, modifier: true },

	{ name: 'Enter', win: 0x0d, x11: 'Return', evdev: 28 },
	{ name: 'Escape', win: 0x1b, x11: 'Escape', evdev: 1 },
	{ name: 'Tab', win: 0x09, x11: 'Tab', evdev: 15 },
	{ name: 'Space', win: 0x20, x11: 'space', evdev: 57 },
	{ name: 'Backspace', win: 0x08, x11: 'BackSpace', evdev: 14 },
	{ name: 'Delete', win: 0x2e, winExtended: true, x11: 'Delete', evdev: 111 },
	{ name: 'Insert', win: 0x2d, winExtended: true, x11: 'Insert', evdev: 110 },
	{ name: 'Home', win: 0x24, winExtended: true, x11: 'Home', evdev: 102 },
	{ name: 'End', win: 0x23, winExtended: true, x11: 'End', evdev: 107 },
	{ name: 'PageUp', win: 0x21, winExtended: true, x11: 'Prior', evdev: 104 },
	{ name: 'PageDown', win: 0x22, winExtended: true, x11: 'Next', evdev: 109 },
	{ name: 'Up', win: 0x26, winExtended: true, x11: 'Up', evdev: 103 },
	{ name: 'Down', win: 0x28, winExtended: true, x11: 'Down', evdev: 108 },
	{ name: 'Left', win: 0x25, winExtended: true, x11: 'Left', evdev: 105 },
	{ name: 'Right', win: 0x27, winExtended: true, x11: 'Right', evdev: 106 },
	{ name: 'CapsLock', win: 0x14, x11: 'Caps_Lock', evdev: 58 },
	{ name: 'PrintScreen', win: 0x2c, winExtended: true, x11: 'Print', evdev: 99 },
	{ name: 'ScrollLock', win: 0x91, x11: 'Scroll_Lock', evdev: 70 },
	{ name: 'Pause', win: 0x13, x11: 'Pause', evdev: 119 },
	{ name: 'Menu', win: 0x5d, winExtended: true, x11: 'Menu', evdev: 127 },

	{ name: 'Minus', win: 0xbd, x11: 'minus', evdev: 12 },
	{ name: 'Equal', win: 0xbb, x11: 'equal', evdev: 13 },
	{ name: 'BracketLeft', win: 0xdb, x11: 'bracketleft', evdev: 26 },
	{ name: 'BracketRight', win: 0xdd, x11: 'bracketright', evdev: 27 },
	{ name: 'Backslash', win: 0xdc, x11: 'backslash', evdev: 43 },
	{ name: 'Semicolon', win: 0xba, x11: 'semicolon', evdev: 39 },
	{ name: 'Quote', win: 0xde, x11: 'apostrophe', evdev: 40 },
	{ name: 'Comma', win: 0xbc, x11: 'comma', evdev: 51 },
	{ name: 'Period', win: 0xbe, x11: 'period', evdev: 52 },
	{ name: 'Slash', win: 0xbf, x11: 'slash', evdev: 53 },
	{ name: 'Backquote', win: 0xc0, x11: 'grave', evdev: 41 },

	{ name: 'NumMultiply', win: 0x6a, x11: 'KP_Multiply', evdev: 55 },
	{ name: 'NumAdd', win: 0x6b, x11: 'KP_Add', evdev: 78 },
	{ name: 'NumSubtract', win: 0x6d, x11: 'KP_Subtract', evdev: 74 },
	{ name: 'NumDecimal', win: 0x6e, x11: 'KP_Decimal', evdev: 83 },
	{ name: 'NumDivide', win: 0x6f, winExtended: true, x11: 'KP_Divide', evdev: 98 },

	{ name: 'VolumeMute', win: 0xad, winExtended: true, x11: 'XF86AudioMute', evdev: 113 },
	{ name: 'VolumeDown', win: 0xae, winExtended: true, x11: 'XF86AudioLowerVolume', evdev: 114 },
	{ name: 'VolumeUp', win: 0xaf, winExtended: true, x11: 'XF86AudioRaiseVolume', evdev: 115 },
	{ name: 'MediaNext', win: 0xb0, winExtended: true, x11: 'XF86AudioNext', evdev: 163 },
	{ name: 'MediaPrev', win: 0xb1, winExtended: true, x11: 'XF86AudioPrev', evdev: 165 },
	{ name: 'MediaStop', win: 0xb2, winExtended: true, x11: 'XF86AudioStop', evdev: 166 },
	{ name: 'MediaPlayPause', win: 0xb3, winExtended: true, x11: 'XF86AudioPlay', evdev: 164 },
]

// Letters
const letterEvdev: Record<string, number> = {
	Q: 16, W: 17, E: 18, R: 19, T: 20, Y: 21, U: 22, I: 23, O: 24, P: 25,
	A: 30, S: 31, D: 32, F: 33, G: 34, H: 35, J: 36, K: 37, L: 38,
	Z: 44, X: 45, C: 46, V: 47, B: 48, N: 49, M: 50,
}
for (let c = 0; c < 26; c++) {
	const ch = String.fromCharCode(65 + c)
	defs.push({ name: ch, win: 0x41 + c, x11: ch.toLowerCase(), evdev: letterEvdev[ch] })
}
// Digit row
for (let d = 0; d <= 9; d++) {
	defs.push({ name: String(d), win: 0x30 + d, x11: String(d), evdev: d === 0 ? 11 : d + 1 })
}
// Numpad digits
const numpadEvdev = [82, 79, 80, 81, 75, 76, 77, 71, 72, 73]
for (let d = 0; d <= 9; d++) {
	defs.push({ name: `Num${d}`, win: 0x60 + d, x11: `KP_${d}`, evdev: numpadEvdev[d] })
}
// Function keys
for (let f = 1; f <= 24; f++) {
	let evdev: number
	if (f <= 10) evdev = 58 + f
	else if (f <= 12) evdev = 76 + f
	else evdev = 170 + f // F13 = 183
	defs.push({ name: `F${f}`, win: 0x6f + f, x11: `F${f}`, evdev })
}

const aliases: Record<string, string> = {
	control: 'Ctrl',
	ctl: 'Ctrl',
	option: 'Alt',
	opt: 'Alt',
	win: 'Meta',
	windows: 'Meta',
	super: 'Meta',
	cmd: 'Meta',
	command: 'Meta',
	return: 'Enter',
	esc: 'Escape',
	del: 'Delete',
	ins: 'Insert',
	pgup: 'PageUp',
	pgdn: 'PageDown',
	pagedn: 'PageDown',
	arrowup: 'Up',
	arrowdown: 'Down',
	arrowleft: 'Left',
	arrowright: 'Right',
	prtsc: 'PrintScreen',
	apps: 'Menu',
	contextmenu: 'Menu',
	'-': 'Minus',
	'=': 'Equal',
	'[': 'BracketLeft',
	']': 'BracketRight',
	'\\': 'Backslash',
	';': 'Semicolon',
	"'": 'Quote',
	',': 'Comma',
	'.': 'Period',
	'/': 'Slash',
	'`': 'Backquote',
	grave: 'Backquote',
	mute: 'VolumeMute',
	playpause: 'MediaPlayPause',
	play: 'MediaPlayPause',
	next: 'MediaNext',
	prev: 'MediaPrev',
	previous: 'MediaPrev',
	mediaprevious: 'MediaPrev',
}

const byName = new Map<string, KeyDef>()
for (const def of defs) byName.set(def.name.toLowerCase(), def)
for (const [alias, target] of Object.entries(aliases)) {
	const def = byName.get(target.toLowerCase())
	if (!def) throw new Error(`Bad alias ${alias} -> ${target}`)
	byName.set(alias, def)
}

export function lookupKey(name: string): KeyDef | undefined {
	return byName.get(name.trim().toLowerCase())
}

export const ALL_KEYS: readonly KeyDef[] = defs

/** A parsed combo: keys pressed in order, released in reverse. */
export type Combo = KeyDef[]

/**
 * Parse "Ctrl+Shift+P" style combos. Returns an error string on failure.
 */
export function parseCombo(text: string): Combo | string {
	if (typeof text !== 'string' || !text.trim()) return 'Empty key combo'
	const parts = text.split('+').map((p) => p.trim())
	if (parts.some((p) => p === '')) return `Malformed key combo "${text}"`
	const keys: KeyDef[] = []
	for (const part of parts) {
		const def = lookupKey(part)
		if (!def) return `Unknown key "${part}" in "${text}"`
		keys.push(def)
	}
	// Put modifiers first so "P+Ctrl" still works as expected
	return [...keys.filter((k) => k.modifier), ...keys.filter((k) => !k.modifier)]
}

export function mustParseCombo(text: string): Combo {
	const res = parseCombo(text)
	if (typeof res === 'string') throw new Error(res)
	return res
}

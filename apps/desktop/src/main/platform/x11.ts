/**
 * Linux X11 backends through libX11 + libXtst via koffi.
 *  - Input: XTest fake key/button events
 *  - Window: _NET_ACTIVE_WINDOW, _NET_WM_PID, _NET_WM_NAME from the window manager, plus /proc/<pid>/exe
 *
 * Under Wayland these only see and reach XWayland apps.
 */
import { readFileSync, readlinkSync } from 'fs'
import koffi from 'koffi'
import type { WindowContext } from '../../shared/types'
import type { KeyDef } from '../engine/keys'
import { normalizeProcessName } from '../engine/profiles'
import type { InputBackend, WindowWatcher } from './types'

type Ptr = unknown

interface Xlib {
	XOpenDisplay: (name: string | null) => Ptr
	XCloseDisplay: (dpy: Ptr) => number
	XDefaultRootWindow: (dpy: Ptr) => number
	XInternAtom: (dpy: Ptr, name: string, onlyIfExists: number) => number
	XGetWindowProperty: (
		dpy: Ptr,
		w: number,
		prop: number,
		offset: number,
		length: number,
		del: number,
		reqType: number,
		actualType: number[],
		actualFormat: number[],
		nitems: number[],
		bytesAfter: number[],
		data: Ptr[]
	) => number
	XFree: (p: Ptr) => number
	XFlush: (dpy: Ptr) => number
	XSync: (dpy: Ptr, discard: number) => number
	XStringToKeysym: (s: string) => number
	XKeysymToKeycode: (dpy: Ptr, sym: number) => number
	XkbKeycodeToKeysym: (dpy: Ptr, kc: number, group: number, level: number) => number
	XSetErrorHandler: (handler: unknown) => Ptr
	XTestFakeKeyEvent: (dpy: Ptr, keycode: number, isPress: number, delay: number) => number
	XTestFakeButtonEvent: (dpy: Ptr, button: number, isPress: number, delay: number) => number
	XTestQueryExtension: (dpy: Ptr, a: number[], b: number[], c: number[], d: number[]) => number
}

const AnyPropertyType = 0
const Success = 0

let xlib: Xlib | null = null
let errorHandler: unknown = null

export function loadXlib(): Xlib {
	if (xlib) return xlib
	const x11 = koffi.load('libX11.so.6')
	const xtst = koffi.load('libXtst.so.6')
	const XErrorHandler = koffi.proto('int QK_XErrorHandler(void *dpy, void *event)')
	xlib = {
		XOpenDisplay: x11.func('void *XOpenDisplay(const char *name)'),
		XCloseDisplay: x11.func('int XCloseDisplay(void *dpy)'),
		XDefaultRootWindow: x11.func('unsigned long XDefaultRootWindow(void *dpy)'),
		XInternAtom: x11.func('unsigned long XInternAtom(void *dpy, const char *name, int only_if_exists)'),
		XGetWindowProperty: x11.func(
			'int XGetWindowProperty(void *dpy, unsigned long w, unsigned long property, long offset, long length, int del, unsigned long req_type, _Out_ unsigned long *actual_type, _Out_ int *actual_format, _Out_ unsigned long *nitems, _Out_ unsigned long *bytes_after, _Out_ void **prop)'
		),
		XFree: x11.func('int XFree(void *data)'),
		XFlush: x11.func('int XFlush(void *dpy)'),
		XSync: x11.func('int XSync(void *dpy, int discard)'),
		XStringToKeysym: x11.func('unsigned long XStringToKeysym(const char *string)'),
		XKeysymToKeycode: x11.func('uint8_t XKeysymToKeycode(void *dpy, unsigned long keysym)'),
		XkbKeycodeToKeysym: x11.func('unsigned long XkbKeycodeToKeysym(void *dpy, uint8_t kc, int group, int level)'),
		XSetErrorHandler: x11.func('void *XSetErrorHandler(QK_XErrorHandler *handler)'),
		XTestFakeKeyEvent: xtst.func('int XTestFakeKeyEvent(void *dpy, unsigned int keycode, int is_press, unsigned long delay)'),
		XTestFakeButtonEvent: xtst.func(
			'int XTestFakeButtonEvent(void *dpy, unsigned int button, int is_press, unsigned long delay)'
		),
		XTestQueryExtension: xtst.func(
			'int XTestQueryExtension(void *dpy, _Out_ int *event_base, _Out_ int *error_base, _Out_ int *major, _Out_ int *minor)'
		),
	}
	// The default Xlib error handler exits the process (e.g. BadWindow when a window
	// closes between two calls). Ignore errors instead; calls just return failure.
	errorHandler = koffi.register(() => 0, koffi.pointer(XErrorHandler))
	xlib.XSetErrorHandler(errorHandler)
	return xlib
}

/** One shared X connection for input and window queries (Xlib is not thread-safe, but we are single-threaded) */
export class X11Connection {
	readonly x: Xlib
	readonly dpy: Ptr
	readonly root: number
	private readonly atoms = new Map<string, number>()

	constructor(displayName?: string) {
		this.x = loadXlib()
		this.dpy = this.x.XOpenDisplay(displayName ?? null)
		if (!this.dpy) throw new Error(`Cannot open X display ${displayName ?? process.env.DISPLAY ?? ''}`)
		this.root = this.x.XDefaultRootWindow(this.dpy)
	}

	atom(name: string): number {
		let a = this.atoms.get(name)
		if (a === undefined) {
			a = this.x.XInternAtom(this.dpy, name, 0)
			this.atoms.set(name, a)
		}
		return a
	}

	/** Read a window property as raw bytes plus its format (8/16/32) */
	getProperty(window: number, name: string, maxLongs = 1024): { format: number; items: number; data: Buffer } | null {
		const type = [0]
		const format = [0]
		const nitems = [0]
		const after = [0]
		const out: Ptr[] = [null]
		const rc = this.x.XGetWindowProperty(this.dpy, window, this.atom(name), 0, maxLongs, 0, AnyPropertyType, type, format, nitems, after, out)
		const ptr = out[0]
		if (rc !== Success || !ptr) return null
		try {
			if (!format[0] || !nitems[0]) return { format: format[0], items: 0, data: Buffer.alloc(0) }
			// Xlib returns format-32 items as C longs (8 bytes on 64-bit), format-16 as shorts
			const itemSize = format[0] === 32 ? koffi.sizeof('long') : format[0] / 8
			const bytes = koffi.decode(ptr, koffi.array('uint8_t', nitems[0] * itemSize)) as Uint8Array
			return { format: format[0], items: nitems[0], data: Buffer.from(bytes) }
		} finally {
			this.x.XFree(ptr)
		}
	}

	getCardinal(window: number, name: string): number | null {
		const prop = this.getProperty(window, name, 1)
		if (!prop || prop.format !== 32 || prop.items < 1) return null
		return Number(koffi.sizeof('long') === 8 ? prop.data.readBigUInt64LE(0) : prop.data.readUInt32LE(0))
	}

	getString(window: number, name: string): string | null {
		const prop = this.getProperty(window, name)
		if (!prop || prop.format !== 8) return null
		return prop.data.toString(name === 'WM_NAME' ? 'latin1' : 'utf8')
	}

	close(): void {
		this.x.XCloseDisplay(this.dpy)
	}
}

export class X11Input implements InputBackend {
	readonly name = 'X11 XTest'
	private readonly keycodes = new Map<string, number>()

	constructor(private readonly conn: X11Connection) {
		const r = [0]
		if (!conn.x.XTestQueryExtension(conn.dpy, r, [0], [0], [0])) {
			throw new Error('The X server does not support the XTEST extension')
		}
	}

	private keycode(key: KeyDef): number {
		let kc = this.keycodes.get(key.x11)
		if (kc === undefined) {
			const sym = this.conn.x.XStringToKeysym(key.x11)
			kc = sym ? this.conn.x.XKeysymToKeycode(this.conn.dpy, sym) : 0
			this.keycodes.set(key.x11, kc)
		}
		if (!kc) throw new Error(`Key "${key.name}" is not on the current keyboard layout`)
		return kc
	}

	private fake(kc: number, down: boolean): void {
		this.conn.x.XTestFakeKeyEvent(this.conn.dpy, kc, down ? 1 : 0, 0)
	}

	tap(keys: KeyDef[]): void {
		const codes = keys.map((k) => this.keycode(k))
		for (const kc of codes) this.fake(kc, true)
		for (const kc of [...codes].reverse()) this.fake(kc, false)
		this.conn.x.XFlush(this.conn.dpy)
	}

	keyDown(key: KeyDef): void {
		this.fake(this.keycode(key), true)
		this.conn.x.XFlush(this.conn.dpy)
	}

	keyUp(key: KeyDef): void {
		this.fake(this.keycode(key), false)
		this.conn.x.XFlush(this.conn.dpy)
	}

	typeText(text: string): void {
		const shift = this.keycode({ name: 'Shift', win: 0, x11: 'Shift_L', evdev: 42 })
		const level3 = this.conn.x.XStringToKeysym('ISO_Level3_Shift')
		const altGr = level3 ? this.conn.x.XKeysymToKeycode(this.conn.dpy, level3) : 0
		const skipped = new Set<string>()
		for (const ch of text.replace(/\r\n/g, '\n')) {
			const cp = ch.codePointAt(0) as number
			let sym: number
			if (ch === '\n') sym = this.conn.x.XStringToKeysym('Return')
			else if (ch === '\t') sym = this.conn.x.XStringToKeysym('Tab')
			else sym = cp < 0x100 ? cp : 0x01000000 | cp
			const kc = this.conn.x.XKeysymToKeycode(this.conn.dpy, sym)
			if (!kc) {
				skipped.add(ch)
				continue
			}
			// Levels: 0 plain, 1 Shift, 2 AltGr, 3 AltGr+Shift
			let level = -1
			for (let l = 0; l < 4 && level < 0; l++) {
				if (this.conn.x.XkbKeycodeToKeysym(this.conn.dpy, kc, 0, l) === sym) level = l
			}
			if (level < 0 || (level >= 2 && !altGr)) {
				skipped.add(ch)
				continue
			}
			const mods = [...(level & 1 ? [shift] : []), ...(level & 2 ? [altGr] : [])]
			for (const m of mods) this.fake(m, true)
			this.fake(kc, true)
			this.fake(kc, false)
			for (const m of [...mods].reverse()) this.fake(m, false)
		}
		this.conn.x.XFlush(this.conn.dpy)
		if (skipped.size) throw new Error(`Could not type characters not on the keyboard layout: ${[...skipped].join(' ')}`)
	}

	scroll(dx: number, dy: number): void {
		// Buttons 4/5 = up/down, 6/7 = left/right. No fractional scrolling via XTest.
		const clicks = (amount: number, neg: number, pos: number) => {
			const n = Math.round(Math.abs(amount))
			const button = amount < 0 ? neg : pos
			for (let i = 0; i < n; i++) {
				this.conn.x.XTestFakeButtonEvent(this.conn.dpy, button, 1, 0)
				this.conn.x.XTestFakeButtonEvent(this.conn.dpy, button, 0, 0)
			}
		}
		clicks(dy, 4, 5)
		clicks(dx, 6, 7)
		this.conn.x.XFlush(this.conn.dpy)
	}
}

export class X11WindowWatcher implements WindowWatcher {
	readonly name = 'X11 _NET_ACTIVE_WINDOW'

	constructor(private readonly conn: X11Connection) {}

	getActive(): WindowContext | null {
		const win = this.conn.getCardinal(this.conn.root, '_NET_ACTIVE_WINDOW')
		if (!win) return null
		const pid = this.conn.getCardinal(win, '_NET_WM_PID') ?? 0
		const title = this.conn.getString(win, '_NET_WM_NAME') ?? this.conn.getString(win, 'WM_NAME') ?? ''
		let path = ''
		let name = ''
		if (pid) {
			try {
				path = readlinkSync(`/proc/${pid}/exe`)
			} catch {
				// Not ours to read (another user, or the process is gone)
			}
			if (!path) {
				try {
					name = readFileSync(`/proc/${pid}/comm`, 'utf8').trim()
				} catch {
					// ignore
				}
			}
		}
		if (!path && !name) {
			// No PID (some X clients don't set it): fall back to the WM_CLASS instance name
			const cls = this.conn.getString(win, 'WM_CLASS')
			if (cls) name = cls.split('\0')[0]
		}
		// Strip " (deleted)" that /proc shows after an in-place upgrade of the binary
		path = path.replace(/ \(deleted\)$/, '')
		return { pid, title, path, process: normalizeProcessName(path || name) }
	}
}

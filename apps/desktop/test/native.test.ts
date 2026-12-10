import koffi from 'koffi'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { lookupKey } from '../src/main/engine/keys'
import { INPUT, KEYBDINPUT, MOUSEINPUT } from '../src/main/platform/win32'

/**
 * These tests send real key presses to whatever display they run on, so they only run
 * when asked: QK_NATIVE_TESTS=1 (set in CI, where the display is a throwaway Xvfb or runner).
 */
const nativeOptIn = process.env.QK_NATIVE_TESTS === '1'

describe('Win32 SendInput layout', () => {
	it('matches the 64-bit Windows ABI', () => {
		// sizeof(INPUT) is 40 on 64-bit Windows; SendInput rejects any other cbSize
		if (process.arch === 'x64' || process.arch === 'arm64') {
			expect(koffi.sizeof(INPUT)).toBe(40)
			expect(koffi.offsetof(INPUT, 'u')).toBe(8)
			expect(koffi.sizeof(MOUSEINPUT)).toBe(32)
			expect(koffi.sizeof(KEYBDINPUT)).toBe(24)
		}
	})
})

describe.runIf(process.platform === 'win32' && nativeOptIn)('Win32 backends', () => {
	it('reads the foreground window without throwing', async () => {
		const { Win32WindowWatcher } = await import('../src/main/platform/win32')
		const ctx = new Win32WindowWatcher().getActive()
		// CI runners may have no foreground window; when there is one it must be well-formed
		if (ctx) {
			expect(typeof ctx.pid).toBe('number')
			expect(typeof ctx.title).toBe('string')
		}
	})

	it('loads SendInput and maps scan codes', async () => {
		const { Win32Input } = await import('../src/main/platform/win32')
		const input = new Win32Input()
		expect(input.name).toContain('SendInput')
	})
})

describe.runIf(process.platform === 'linux' && !!process.env.DISPLAY && nativeOptIn)('X11 backends', () => {
	// One connection for the whole block: Xvfb resets when its last client disconnects,
	// and a connection opened during that reset is refused
	let conn: import('../src/main/platform/x11').X11Connection
	beforeAll(async () => {
		const { X11Connection } = await import('../src/main/platform/x11')
		conn = new X11Connection()
	})
	afterAll(() => conn?.close())

	it('presses and releases keys through XTest', async () => {
		const { X11Input } = await import('../src/main/platform/x11')
		const input = new X11Input(conn)
		const x11 = koffi.load('libX11.so.6')
		const XQueryKeymap = x11.func('int XQueryKeymap(void *dpy, _Out_ uint8_t *keys_return)')
		const XSync = x11.func('int XSync(void *dpy, int discard)')
		const XKeysymToKeycode = x11.func('uint8_t XKeysymToKeycode(void *dpy, unsigned long keysym)')
		const XStringToKeysym = x11.func('unsigned long XStringToKeysym(const char *s)')

		const isDown = (sym: string) => {
			XSync(conn.dpy, 0)
			const kc = XKeysymToKeycode(conn.dpy, XStringToKeysym(sym))
			const map = Buffer.alloc(32)
			XQueryKeymap(conn.dpy, map)
			return (map[kc >> 3] & (1 << (kc & 7))) !== 0
		}

		const shift = lookupKey('Shift')!
		input.keyDown(shift)
		expect(isDown('Shift_L')).toBe(true)
		input.keyUp(shift)
		expect(isDown('Shift_L')).toBe(false)

		input.tap([lookupKey('Ctrl')!, lookupKey('C')!])
		expect(isDown('Control_L')).toBe(false)
		expect(isDown('c')).toBe(false)

		input.typeText('Hi there!\n')
		input.scroll(0, 2)
		input.scroll(-1, 0)
		expect(isDown('Shift_L')).toBe(false)
	})

	it('reads the active window, its PID, title and executable', async () => {
		const { X11WindowWatcher } = await import('../src/main/platform/x11')
		const x11 = koffi.load('libX11.so.6')
		const XCreateSimpleWindow = x11.func(
			'unsigned long XCreateSimpleWindow(void *dpy, unsigned long parent, int x, int y, unsigned int w, unsigned int h, unsigned int bw, unsigned long border, unsigned long bg)'
		)
		const XChangeProperty = x11.func(
			'int XChangeProperty(void *dpy, unsigned long w, unsigned long property, unsigned long type, int format, int mode, const void *data, int nelements)'
		)
		const XDeleteProperty = x11.func('int XDeleteProperty(void *dpy, unsigned long w, unsigned long property)')
		const XDestroyWindow = x11.func('int XDestroyWindow(void *dpy, unsigned long w)')
		const XSync = x11.func('int XSync(void *dpy, int discard)')
		const PropModeReplace = 0
		const XA_CARDINAL = 6
		const XA_WINDOW = 33

		const watcher = new X11WindowWatcher(conn)
		const win = XCreateSimpleWindow(conn.dpy, conn.root, 0, 0, 10, 10, 0, 0, 0)
		const long = (n: number) => {
			const b = Buffer.alloc(8)
			b.writeBigUInt64LE(BigInt(n))
			return b
		}
		const title = Buffer.from('Résumé – Editor', 'utf8')
		XChangeProperty(conn.dpy, win, conn.atom('_NET_WM_PID'), XA_CARDINAL, 32, PropModeReplace, long(process.pid), 1)
		XChangeProperty(conn.dpy, win, conn.atom('_NET_WM_NAME'), conn.atom('UTF8_STRING'), 8, PropModeReplace, title, title.length)
		XChangeProperty(conn.dpy, conn.root, conn.atom('_NET_ACTIVE_WINDOW'), XA_WINDOW, 32, PropModeReplace, long(win), 1)
		XSync(conn.dpy, 0)

		const ctx = watcher.getActive()
		expect(ctx).not.toBeNull()
		expect(ctx!.pid).toBe(process.pid)
		expect(ctx!.title).toBe('Résumé – Editor')
		expect(ctx!.path).toBe(process.execPath)
		expect(ctx!.process).toBe('node')

		// A destroyed window must not crash the app (Xlib's default handler would exit)
		XDestroyWindow(conn.dpy, win)
		XSync(conn.dpy, 0)
		const gone = watcher.getActive()
		expect(gone === null || gone.pid === 0).toBe(true)

		XDeleteProperty(conn.dpy, conn.root, conn.atom('_NET_ACTIVE_WINDOW'))
		XSync(conn.dpy, 0)
		expect(watcher.getActive()).toBeNull()
	})
})

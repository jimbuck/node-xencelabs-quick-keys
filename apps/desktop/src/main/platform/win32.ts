/**
 * Windows backends, calling user32/kernel32 directly through koffi (no native build step).
 *  - Input: SendInput with virtual-key + scan codes, KEYEVENTF_UNICODE for text, MOUSEEVENTF_(H)WHEEL for scrolling
 *  - Window: GetForegroundWindow + QueryFullProcessImageNameW + GetWindowTextW
 *
 * Note: Windows blocks synthesized input into apps running as administrator unless
 * this app also runs as administrator (UIPI).
 */
import koffi from 'koffi'
import type { WindowContext } from '../../shared/types'
import type { KeyDef } from '../engine/keys'
import { normalizeProcessName } from '../engine/profiles'
import type { InputBackend, WindowWatcher } from './types'

const INPUT_MOUSE = 0
const INPUT_KEYBOARD = 1
const KEYEVENTF_EXTENDEDKEY = 0x0001
const KEYEVENTF_KEYUP = 0x0002
const KEYEVENTF_UNICODE = 0x0004
const MOUSEEVENTF_WHEEL = 0x0800
const MOUSEEVENTF_HWHEEL = 0x1000
const WHEEL_DELTA = 120
const MAPVK_VK_TO_VSC = 0
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000

// Explicit 32-bit types (instead of `long`) so the layout is also checkable on non-Windows hosts
export const MOUSEINPUT = koffi.struct('QK_MOUSEINPUT', {
	dx: 'int32_t',
	dy: 'int32_t',
	mouseData: 'int32_t', // DWORD in the headers, but wheel deltas are signed
	dwFlags: 'uint32_t',
	time: 'uint32_t',
	dwExtraInfo: 'uintptr_t',
})
export const KEYBDINPUT = koffi.struct('QK_KEYBDINPUT', {
	wVk: 'uint16_t',
	wScan: 'uint16_t',
	dwFlags: 'uint32_t',
	time: 'uint32_t',
	dwExtraInfo: 'uintptr_t',
})
export const HARDWAREINPUT = koffi.struct('QK_HARDWAREINPUT', {
	uMsg: 'uint32_t',
	wParamL: 'uint16_t',
	wParamH: 'uint16_t',
})
export const INPUT = koffi.struct('QK_INPUT', {
	type: 'uint32_t',
	u: koffi.union('QK_INPUT_UNION', { mi: MOUSEINPUT, ki: KEYBDINPUT, hi: HARDWAREINPUT }),
})

type InputEvent = { type: number; u: { ki: object } | { mi: object } }

interface User32 {
	SendInput: (count: number, inputs: InputEvent[], size: number) => number
	MapVirtualKeyW: (code: number, mapType: number) => number
	GetForegroundWindow: () => unknown
	GetWindowThreadProcessId: (hwnd: unknown, pid: number[]) => number
	GetWindowTextW: (hwnd: unknown, buf: Buffer, max: number) => number
	GetWindowTextLengthW: (hwnd: unknown) => number
}

interface Kernel32 {
	OpenProcess: (access: number, inherit: number, pid: number) => unknown
	CloseHandle: (h: unknown) => number
	QueryFullProcessImageNameW: (h: unknown, flags: number, buf: Buffer, size: number[]) => number
}

let user32: User32 | null = null
let kernel32: Kernel32 | null = null

function loadUser32(): User32 {
	if (user32) return user32
	const lib = koffi.load('user32.dll')
	user32 = {
		SendInput: lib.func('uint32_t __stdcall SendInput(uint32_t cInputs, QK_INPUT *pInputs, int cbSize)'),
		MapVirtualKeyW: lib.func('uint32_t __stdcall MapVirtualKeyW(uint32_t uCode, uint32_t uMapType)'),
		GetForegroundWindow: lib.func('void * __stdcall GetForegroundWindow()'),
		GetWindowThreadProcessId: lib.func(
			'uint32_t __stdcall GetWindowThreadProcessId(void *hWnd, _Out_ uint32_t *lpdwProcessId)'
		),
		GetWindowTextW: lib.func('int __stdcall GetWindowTextW(void *hWnd, void *lpString, int nMaxCount)'),
		GetWindowTextLengthW: lib.func('int __stdcall GetWindowTextLengthW(void *hWnd)'),
	}
	return user32
}

function loadKernel32(): Kernel32 {
	if (kernel32) return kernel32
	const lib = koffi.load('kernel32.dll')
	kernel32 = {
		OpenProcess: lib.func('void * __stdcall OpenProcess(uint32_t dwDesiredAccess, int bInheritHandle, uint32_t dwProcessId)'),
		CloseHandle: lib.func('int __stdcall CloseHandle(void *hObject)'),
		QueryFullProcessImageNameW: lib.func(
			'int __stdcall QueryFullProcessImageNameW(void *hProcess, uint32_t dwFlags, void *lpExeName, _Inout_ uint32_t *lpdwSize)'
		),
	}
	return kernel32
}

export class Win32Input implements InputBackend {
	readonly name = 'Windows SendInput'
	private readonly u = loadUser32()
	private readonly size = koffi.sizeof(INPUT)
	private readonly scanCache = new Map<number, number>()

	private scan(vk: number): number {
		let sc = this.scanCache.get(vk)
		if (sc === undefined) {
			sc = this.u.MapVirtualKeyW(vk, MAPVK_VK_TO_VSC)
			this.scanCache.set(vk, sc)
		}
		return sc
	}

	private keyEvent(key: KeyDef, down: boolean): InputEvent {
		let flags = down ? 0 : KEYEVENTF_KEYUP
		if (key.winExtended) flags |= KEYEVENTF_EXTENDEDKEY
		return {
			type: INPUT_KEYBOARD,
			u: { ki: { wVk: key.win, wScan: this.scan(key.win), dwFlags: flags, time: 0, dwExtraInfo: 0 } },
		}
	}

	private send(events: InputEvent[]): void {
		if (events.length === 0) return
		const sent = this.u.SendInput(events.length, events, this.size)
		if (sent !== events.length) {
			throw new Error(
				'Windows blocked the synthesized input. If the focused app runs as administrator, run QuickKeys Desktop as administrator too.'
			)
		}
	}

	tap(keys: KeyDef[]): void {
		this.send([...keys.map((k) => this.keyEvent(k, true)), ...[...keys].reverse().map((k) => this.keyEvent(k, false))])
	}

	keyDown(key: KeyDef): void {
		this.send([this.keyEvent(key, true)])
	}

	keyUp(key: KeyDef): void {
		this.send([this.keyEvent(key, false)])
	}

	typeText(text: string): void {
		const events: InputEvent[] = []
		const normalized = text.replace(/\r\n/g, '\n')
		for (let i = 0; i < normalized.length; i++) {
			const unit = normalized.charCodeAt(i) // UTF-16 code units; surrogate pairs are sent as two units
			if (unit === 0x0a) {
				// Newline: a real Enter key works in more apps than a unicode LF
				const enter: KeyDef = { name: 'Enter', win: 0x0d, x11: 'Return', evdev: 28 }
				events.push(this.keyEvent(enter, true), this.keyEvent(enter, false))
				continue
			}
			for (const up of [false, true]) {
				events.push({
					type: INPUT_KEYBOARD,
					u: {
						ki: {
							wVk: 0,
							wScan: unit,
							dwFlags: KEYEVENTF_UNICODE | (up ? KEYEVENTF_KEYUP : 0),
							time: 0,
							dwExtraInfo: 0,
						},
					},
				})
			}
		}
		this.send(events)
	}

	scroll(dx: number, dy: number): void {
		const events: InputEvent[] = []
		if (dy) events.push(this.wheelEvent(MOUSEEVENTF_WHEEL, Math.round(-dy * WHEEL_DELTA)))
		if (dx) events.push(this.wheelEvent(MOUSEEVENTF_HWHEEL, Math.round(dx * WHEEL_DELTA)))
		this.send(events)
	}

	private wheelEvent(flag: number, amount: number): InputEvent {
		return {
			type: INPUT_MOUSE,
			u: { mi: { dx: 0, dy: 0, mouseData: amount, dwFlags: flag, time: 0, dwExtraInfo: 0 } },
		}
	}
}

export class Win32WindowWatcher implements WindowWatcher {
	readonly name = 'Windows foreground window'
	private readonly u = loadUser32()
	private readonly k = loadKernel32()
	private titleBuf = Buffer.alloc(1024)
	private readonly pathBuf = Buffer.alloc(2048)

	getActive(): WindowContext | null {
		const hwnd = this.u.GetForegroundWindow()
		if (!hwnd) return null
		const pidOut = [0]
		this.u.GetWindowThreadProcessId(hwnd, pidOut)
		const pid = pidOut[0]
		// Size the buffer to the title so long titles (e.g. browser tabs) are not cut off
		const wanted = (this.u.GetWindowTextLengthW(hwnd) + 1) * 2
		if (wanted > this.titleBuf.length) this.titleBuf = Buffer.alloc(wanted)
		const titleLen = this.u.GetWindowTextW(hwnd, this.titleBuf, this.titleBuf.length / 2)
		const title = titleLen > 0 ? this.titleBuf.toString('utf16le', 0, titleLen * 2) : ''
		const path = pid ? this.processPath(pid) : ''
		return { pid, title, path, process: path ? normalizeProcessName(path) : '' }
	}

	private processPath(pid: number): string {
		let path = ''
		const handle = this.k.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid)
		if (handle) {
			try {
				const size = [this.pathBuf.length / 2]
				if (this.k.QueryFullProcessImageNameW(handle, 0, this.pathBuf, size)) {
					path = this.pathBuf.toString('utf16le', 0, size[0] * 2)
				}
			} finally {
				this.k.CloseHandle(handle)
			}
		}
		return path
	}
}

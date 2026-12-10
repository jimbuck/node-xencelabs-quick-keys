import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { parseConfig } from '../src/main/config/load'

const defaultYaml = readFileSync(join(__dirname, '../resources/default-config.yaml'), 'utf8')

describe('config', () => {
	it('parses the shipped default config', () => {
		const res = parseConfig(defaultYaml)
		if (!res.ok) throw new Error(res.errors.join('\n'))
		expect(res.config.global.keys).toHaveLength(4)
		expect(res.config.global.keys[0]).toEqual({ label: 'Copy', action: { type: 'keys', combo: 'Ctrl+C' } })
		expect(res.config.apps.map((a) => a.id)).toEqual(['browser', 'vscode', 'resolve', 'premiere'])
		expect(res.config.buttons['8'].tap).toEqual({ type: 'page', to: 'next' })
		expect(res.config.apps[0].match.process).toContain('chrome')
	})

	it('treats an empty file as all defaults', () => {
		const res = parseConfig('')
		if (!res.ok) throw new Error(res.errors.join('\n'))
		expect(res.config.device.globalRow).toEqual([0, 1, 2, 3])
		expect(res.config.global.keys).toEqual([null, null, null, null])
		expect(res.config.wheel).toEqual([
			{ name: 'Scroll', accel: false, step: 1, horizontal: false, invert: false },
		])
		expect(res.config.fallback.pages).toHaveLength(1)
	})

	it('expands shorthands', () => {
		const res = parseConfig(`
global:
  keys:
    - { label: A, text: hello }
    - { label: B, launch: { path: notepad.exe, args: [x.txt] } }
    - { label: C, scroll: down, amount: 3 }
    - { label: D, multi: [Ctrl+A, { url: "https://example.com" }], delayMs: 10 }
apps:
  - id: x
    match: { process: foo }
    keys: [ { label: Hi, keys: [Ctrl+K, Ctrl+S] }, null, { label: Pg, page: 2 } ]
`)
		if (!res.ok) throw new Error(res.errors.join('\n'))
		const [a, b, c, d] = res.config.global.keys
		expect(a?.action).toEqual({ type: 'text', text: 'hello' })
		expect(b?.action).toEqual({ type: 'launch', path: 'notepad.exe', args: ['x.txt'] })
		expect(c?.action).toEqual({ type: 'scroll', direction: 'down', amount: 3 })
		expect(d?.action).toEqual({
			type: 'multi',
			delayMs: 10,
			actions: [
				{ type: 'keys', combo: 'Ctrl+A' },
				{ type: 'url', url: 'https://example.com' },
			],
		})
		const app = res.config.apps[0]
		expect(app.match.process).toEqual(['foo'])
		expect(app.pages[0].keys).toEqual([
			{ label: 'Hi', action: { type: 'keys', combo: ['Ctrl+K', 'Ctrl+S'] } },
			null,
			{ label: 'Pg', action: { type: 'page', to: 2 } },
			null,
		])
	})

	it('reports readable errors', () => {
		const res = parseConfig(`
global:
  keys:
    - { label: WayTooLong, keys: Ctrl+C }
    - { label: Bad, keys: Ctrl+Nope }
apps:
  - id: x
    match: { title: "([" }
    keys: []
`)
		expect(res.ok).toBe(false)
		if (res.ok) return
		const text = res.errors.join('\n')
		expect(text).toContain('global.keys[0].label')
		expect(text).toContain('Unknown key "Nope"')
		expect(text).toContain('apps[0].match.title: Invalid regex')
	})

	it('rejects YAML syntax errors', () => {
		const res = parseConfig('global: [unclosed')
		expect(res.ok).toBe(false)
	})

	it('rejects unlabeled keys in rows', () => {
		const res = parseConfig('device: { globalRow: [0,1,2,8] }')
		expect(res.ok).toBe(false)
		if (res.ok) return
		expect(res.errors.join('\n')).toMatch(/device\.globalRow\[3\]: Row keys must be 0-7/)
	})

	it('rejects overlapping rows and buttons on row keys', () => {
		const res = parseConfig(`
device: { globalRow: [0,1,2,3], appRow: [3,4,5,6] }
buttons: { "0": { tap: { page: next } } }
`)
		expect(res.ok).toBe(false)
		if (res.ok) return
		expect(res.errors.join('\n')).toMatch(/must not share keys/)
		expect(res.errors.join('\n')).toMatch(/Key 0 is already used/)
	})

	it('bounds scroll amounts', () => {
		expect(parseConfig(`global: { keys: [ { scroll: down, amount: .inf } ] }`).ok).toBe(false)
		expect(parseConfig(`global: { keys: [ { scroll: down, amount: 1000 } ] }`).ok).toBe(false)
		expect(parseConfig(`global: { keys: [ { scroll: down, amount: 3 } ] }`).ok).toBe(true)
	})

	it('reserves the fallback id and rejects empty process lists', () => {
		expect(parseConfig(`apps: [ { id: __fallback__, match: { process: x }, keys: [] } ]`).ok).toBe(false)
		expect(parseConfig(`apps: [ { id: a, match: { process: [] }, keys: [] } ]`).ok).toBe(false)
	})

	it('treats an empty file as defaults but rejects an explicit null', () => {
		expect(parseConfig('').ok).toBe(true)
		expect(parseConfig('# only a comment\n').ok).toBe(true)
		expect(parseConfig('null').ok).toBe(false)
	})

	it('rejects recursive aliases without throwing', () => {
		const res = parseConfig('global: &a { keys: [ *a ] }')
		expect(res.ok).toBe(false)
	})
})

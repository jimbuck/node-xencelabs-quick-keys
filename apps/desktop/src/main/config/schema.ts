import { z } from 'zod'
import { parseCombo } from '../engine/keys'

/** Max characters the device can show on a key label */
export const LABEL_MAX = 8
/** Max characters the device can show in an overlay */
export const OVERLAY_MAX = 32

const combo = z.string().superRefine((val, ctx) => {
	const res = parseCombo(val)
	if (typeof res === 'string') ctx.addIssue({ code: z.ZodIssueCode.custom, message: res })
})

const comboOrSequence = z.union([combo, z.array(combo).min(1)])

/* ------------------------------------------------------------------ actions */

export type Action =
	| { type: 'keys'; combo: string | string[] }
	| { type: 'hold'; keys: string }
	| { type: 'text'; text: string }
	| { type: 'scroll'; direction: 'up' | 'down' | 'left' | 'right'; amount: number }
	| { type: 'launch'; path: string; args: string[] }
	| { type: 'url'; url: string }
	| { type: 'shell'; command: string }
	| { type: 'page'; to: 'next' | 'prev' | number }
	| { type: 'wheelMode'; to: 'next' | 'prev' | number }
	| { type: 'pin' }
	| { type: 'none' }
	| { type: 'multi'; actions: Action[]; delayMs: number }

/** Action types the engine handles itself (navigation) */
export type InternalAction = Extract<Action, { type: 'page' | 'wheelMode' | 'pin' | 'none' | 'multi' }>
/** Action types the OS-facing ActionRunner handles */
export type ExternalAction = Exclude<Action, InternalAction>

const SHORTHAND_KEYS = [
	'keys',
	'hold',
	'text',
	'scroll',
	'launch',
	'url',
	'shell',
	'page',
	'wheelMode',
	'pin',
	'multi',
] as const

/**
 * Expand YAML shorthands into explicit `{ type: ... }` actions:
 *   "Ctrl+C"                     -> { type: keys, combo: "Ctrl+C" }
 *   { keys: Ctrl+C }             -> { type: keys, combo: Ctrl+C }
 *   { url: https://... }         -> { type: url, url: ... }
 *   { launch: notepad.exe }      -> { type: launch, path: notepad.exe }
 *   { scroll: down, amount: 3 }  -> { type: scroll, direction: down, amount: 3 }
 *   { page: next }               -> { type: page, to: next }
 *   { multi: [...] }             -> { type: multi, actions: [...] }
 */
export function expandActionShorthand(input: unknown): unknown {
	if (typeof input === 'string') return { type: 'keys', combo: input }
	if (!input || typeof input !== 'object' || Array.isArray(input)) return input
	const obj = input as Record<string, unknown>
	if ('type' in obj) return obj
	const present = SHORTHAND_KEYS.filter((k) => k in obj)
	if (present.length !== 1) return obj // let the schema report the problem
	const key = present[0]
	const value = obj[key]
	const rest = { ...obj }
	delete rest[key]
	switch (key) {
		case 'keys':
			return { ...rest, type: 'keys', combo: value }
		case 'hold':
			return { ...rest, type: 'hold', keys: value }
		case 'text':
			return { ...rest, type: 'text', text: value }
		case 'scroll':
			return { ...rest, type: 'scroll', direction: value }
		case 'launch':
			if (value && typeof value === 'object') return { ...rest, ...(value as object), type: 'launch' }
			return { ...rest, type: 'launch', path: value }
		case 'url':
			return { ...rest, type: 'url', url: value }
		case 'shell':
			return { ...rest, type: 'shell', command: value }
		case 'page':
			return { ...rest, type: 'page', to: value }
		case 'wheelMode':
			return { ...rest, type: 'wheelMode', to: value }
		case 'pin':
			return { ...rest, type: 'pin' }
		case 'multi':
			return { ...rest, type: 'multi', actions: value }
	}
}

const navTarget = z.union([z.literal('next'), z.literal('prev'), z.number().int().min(1)])

export const actionSchema: z.ZodType<Action, z.ZodTypeDef, unknown> = z.lazy(() =>
	z.preprocess(
		expandActionShorthand,
		z.discriminatedUnion('type', [
			z.object({ type: z.literal('keys'), combo: comboOrSequence }).strict(),
			z.object({ type: z.literal('hold'), keys: combo }).strict(),
			z.object({ type: z.literal('text'), text: z.string().min(1) }).strict(),
			z
				.object({
					type: z.literal('scroll'),
					direction: z.enum(['up', 'down', 'left', 'right']),
					amount: z.number().positive().finite().max(100).default(1),
				})
				.strict(),
			z
				.object({
					type: z.literal('launch'),
					path: z.string().min(1),
					args: z.array(z.string()).default([]),
				})
				.strict(),
			z.object({ type: z.literal('url'), url: z.string().url() }).strict(),
			z.object({ type: z.literal('shell'), command: z.string().min(1) }).strict(),
			z.object({ type: z.literal('page'), to: navTarget }).strict(),
			z.object({ type: z.literal('wheelMode'), to: navTarget }).strict(),
			z.object({ type: z.literal('pin') }).strict(),
			z.object({ type: z.literal('none') }).strict(),
			z
				.object({
					type: z.literal('multi'),
					actions: z.array(actionSchema).min(1),
					delayMs: z.number().int().min(0).max(5000).default(0),
				})
				.strict(),
		])
	)
)

/* ----------------------------------------------------------------- bindings */

export interface Binding {
	label: string
	action: Action
}

const labelSchema = z
	.string()
	.max(LABEL_MAX, { message: `Labels can be at most ${LABEL_MAX} characters (the device limit)` })

/**
 * A labeled key. Either `{ label, action: {...} }` or `{ label, <shorthand> }`,
 * e.g. `{ label: Copy, keys: Ctrl+C }`. `null` leaves the key blank.
 */
export const bindingSchema = z.preprocess(
	(input) => {
		if (!input || typeof input !== 'object' || Array.isArray(input)) return input
		const obj = input as Record<string, unknown>
		if ('action' in obj) return obj
		const { label, ...rest } = obj
		return { label, action: Object.keys(rest).length ? rest : { type: 'none' } }
	},
	z.object({ label: labelSchema.default(''), action: actionSchema }).strict()
)

const rowSchema = z
	.array(bindingSchema.nullable())
	.max(4, { message: 'A row has 4 keys' })
	.transform((row) => {
		const out: Array<Binding | null> = [...row]
		while (out.length < 4) out.push(null)
		return out
	})

/* -------------------------------------------------------------------- wheel */

export interface WheelMode {
	name: string
	/** Combo to send per counter-clockwise tick. If set with `right`, the mode sends keys instead of scrolling */
	left?: string
	/** Combo to send per clockwise tick */
	right?: string
	/** Speed up when the dial is spun quickly */
	accel: boolean
	/** Scroll notches per tick (scroll modes) */
	step: number
	/** Scroll sideways instead of up/down */
	horizontal: boolean
	/** Flip direction */
	invert: boolean
}

export const wheelModeSchema = z
	.object({
		name: z.string().min(1).max(OVERLAY_MAX),
		left: combo.optional(),
		right: combo.optional(),
		accel: z.boolean().default(false),
		step: z.number().positive().max(20).default(1),
		horizontal: z.boolean().default(false),
		invert: z.boolean().default(false),
	})
	.strict()
	.refine((m) => (m.left === undefined) === (m.right === undefined), {
		message: 'A key-based wheel mode needs both `left` and `right`',
	})

const wheelListSchema = z.array(wheelModeSchema).min(1)

/* ----------------------------------------------------------------- profiles */

const pageSchema = z
	.object({
		name: z.string().max(OVERLAY_MAX).optional(),
		keys: rowSchema,
	})
	.strict()

const colorSchema = z
	.string()
	.regex(/^#?[0-9a-fA-F]{6}$/, { message: 'Colors are hex like "#ff8800"' })
	.transform((c) => (c.startsWith('#') ? c : `#${c}`))

const regexString = z.string().superRefine((val, ctx) => {
	try {
		new RegExp(val, 'i')
	} catch (e) {
		ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Invalid regex: ${(e as Error).message}` })
	}
})

const stringOrList = z.union([z.string(), z.array(z.string())]).transform((v) => (Array.isArray(v) ? v : [v]))
const nonEmptyStringOrList = z
	.union([z.string().min(1), z.array(z.string().min(1)).min(1)])
	.transform((v) => (Array.isArray(v) ? v : [v]))

/** Allow `keys: [...]` on a profile as shorthand for a single page */
function expandPages(input: unknown): unknown {
	if (!input || typeof input !== 'object' || Array.isArray(input)) return input
	const obj = input as Record<string, unknown>
	if ('keys' in obj && !('pages' in obj)) {
		const { keys, ...rest } = obj
		return { ...rest, pages: [{ keys }] }
	}
	return obj
}

const profileBody = {
	name: z.string().max(OVERLAY_MAX).optional(),
	color: colorSchema.optional(),
	pages: z.array(pageSchema).min(1),
	/** Wheel modes for this profile. Falls back to the global `wheel` list */
	wheel: wheelListSchema.optional(),
}

export const appProfileSchema = z.preprocess(
	expandPages,
	z
		.object({
			id: z
				.string()
				.min(1)
				.refine((id) => id !== '__fallback__', { message: '"__fallback__" is reserved for the fallback profile' }),
			match: z
				.object({
					/** Process / executable name, with or without .exe, case-insensitive */
					process: nonEmptyStringOrList.optional(),
					/** Regex tested against the window title */
					title: regexString.optional(),
					/** Regex tested against the full executable path */
					path: regexString.optional(),
				})
				.strict()
				.refine((m) => m.process || m.title || m.path, {
					message: 'match needs at least one of process, title or path',
				}),
			...profileBody,
		})
		.strict()
)

export const fallbackProfileSchema = z.preprocess(expandPages, z.object(profileBody).strict())

/* -------------------------------------------------------------------- root */

/** Only keys 0..7 have a screen label; 8 and 9 are the unlabeled buttons configured under `buttons` */
const labeledKeyIndex = z
	.number()
	.int()
	.min(0)
	.max(7, { message: 'Row keys must be 0-7 (the labeled keys); 8 and 9 are configured under `buttons`' })

const buttonSchema = z
	.object({
		tap: actionSchema.optional(),
		hold: actionSchema.optional(),
	})
	.strict()

export const configSchema = z
	.object({
		device: z
			.object({
				brightness: z.enum(['off', 'low', 'medium', 'full']).default('full'),
				orientation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).default(0),
				/** 1 = slowest, 5 = fastest */
				wheelSpeed: z.number().int().min(1).max(5).default(3),
				sleepMinutes: z.number().int().min(0).max(255).default(30),
				/** Wheel ring color when a profile does not set one */
				color: colorSchema.default('#ffffff'),
				/** Device key indexes for the global (fixed) row, left to right */
				globalRow: z.array(labeledKeyIndex).length(4).default([0, 1, 2, 3]),
				/** Device key indexes for the app-specific row, left to right */
				appRow: z.array(labeledKeyIndex).length(4).default([4, 5, 6, 7]),
				/** How long a button must be held to count as a hold */
				longPressMs: z.number().int().min(150).max(3000).default(400),
			})
			.strict()
			.default({}),
		global: z
			.object({
				keys: rowSchema.default([]),
			})
			.strict()
			.default({}),
		/** Unlabeled buttons (the dial's center button and the extra key), by device key index */
		buttons: z.record(z.string().regex(/^[0-9]$/), buttonSchema).default({}),
		/** Default wheel modes, used by profiles that do not define their own */
		wheel: wheelListSchema.default([{ name: 'Scroll' }]),
		overlay: z
			.object({
				seconds: z.number().int().min(1).max(10).default(1),
				onProfileChange: z.boolean().default(false),
				onPageChange: z.boolean().default(true),
				onWheelModeChange: z.boolean().default(true),
			})
			.strict()
			.default({}),
		/** Windows that never switch the profile (e.g. this app's own window, launchers, the taskbar) */
		ignore: z
			.object({
				process: stringOrList.default([]),
			})
			.strict()
			.default({}),
		apps: z.array(appProfileSchema).default([]),
		fallback: fallbackProfileSchema.default({ pages: [{ keys: [] }] }),
	})
	.strict()
	.superRefine((cfg, ctx) => {
		const all = [...cfg.device.globalRow, ...cfg.device.appRow]
		if (new Set(all).size !== all.length) {
			ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['device'], message: 'globalRow and appRow must not share keys' })
		}
		const ids = new Set<string>()
		cfg.apps.forEach((app, i) => {
			if (ids.has(app.id)) {
				ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['apps', i, 'id'], message: `Duplicate app id "${app.id}"` })
			}
			ids.add(app.id)
		})
		for (const idx of Object.keys(cfg.buttons).map(Number)) {
			if (all.includes(idx)) {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					path: ['buttons', String(idx)],
					message: `Key ${idx} is already used by globalRow/appRow`,
				})
			}
		}
	})

export type Config = z.output<typeof configSchema>
export type AppProfile = z.output<typeof appProfileSchema>
export type FallbackProfile = z.output<typeof fallbackProfileSchema>
export type Page = z.output<typeof pageSchema>

/** Format zod issues as readable lines like `apps[2].pages[0].keys[1].label: ...` */
export function formatIssues(err: z.ZodError): string[] {
	return err.issues.map((issue) => {
		const path = issue.path
			.map((p, i) => (typeof p === 'number' ? `[${p}]` : i === 0 ? p : `.${p}`))
			.join('')
		return path ? `${path}: ${issue.message}` : issue.message
	})
}

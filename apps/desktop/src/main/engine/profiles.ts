import type { WindowContext } from '../../shared/types'
import type { AppProfile, Config, FallbackProfile } from '../config/schema'

export const FALLBACK_ID = '__fallback__'

export interface ResolvedProfile {
	id: string
	name: string
	profile: AppProfile | FallbackProfile
}

/** "C:\\Program Files\\Foo\\Bar.EXE" -> "bar" */
export function normalizeProcessName(name: string): string {
	const base = name.split(/[\\/]/).pop() ?? name
	return base.replace(/\.exe$/i, '').trim().toLowerCase()
}

const regexCache = new Map<string, RegExp>()
function re(source: string): RegExp {
	let r = regexCache.get(source)
	if (!r) {
		r = new RegExp(source, 'i')
		regexCache.set(source, r)
	}
	return r
}

/** All given criteria must match */
export function profileMatches(profile: AppProfile, ctx: WindowContext): boolean {
	const { process, title, path } = profile.match
	if (process) {
		const name = normalizeProcessName(ctx.process)
		if (!process.some((p) => normalizeProcessName(p) === name)) return false
	}
	if (title !== undefined && !re(title).test(ctx.title)) return false
	if (path !== undefined && !re(path).test(ctx.path)) return false
	return true
}

export function isIgnored(config: Config, ctx: WindowContext): boolean {
	const name = normalizeProcessName(ctx.process)
	return config.ignore.process.some((p) => normalizeProcessName(p) === name)
}

export function resolveProfile(config: Config, ctx: WindowContext | null): ResolvedProfile {
	if (ctx) {
		for (const app of config.apps) {
			if (profileMatches(app, ctx)) return { id: app.id, name: app.name ?? app.id, profile: app }
		}
	}
	return { id: FALLBACK_ID, name: config.fallback.name ?? 'Default', profile: config.fallback }
}

export function findProfileById(config: Config, id: string): ResolvedProfile | null {
	if (id === FALLBACK_ID) return { id, name: config.fallback.name ?? 'Default', profile: config.fallback }
	const app = config.apps.find((a) => a.id === id)
	return app ? { id: app.id, name: app.name ?? app.id, profile: app } : null
}

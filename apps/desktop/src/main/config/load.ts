import { parseDocument } from 'yaml'
import { Config, configSchema, formatIssues } from './schema'

export type ParseResult = { ok: true; config: Config } | { ok: false; errors: string[] }

/** True if the value contains a reference back to itself (possible with YAML aliases) */
function hasCycle(value: unknown, seen = new Set<object>()): boolean {
	if (!value || typeof value !== 'object') return false
	if (seen.has(value)) return true
	seen.add(value)
	for (const v of Object.values(value)) if (hasCycle(v, seen)) return true
	seen.delete(value)
	return false
}

/** Parse and validate YAML config text. Never throws. */
export function parseConfig(text: string): ParseResult {
	try {
		const doc = parseDocument(text, { prettyErrors: true })
		if (doc.errors.length) return { ok: false, errors: doc.errors.map((e) => `YAML: ${e.message}`) }
		// An empty file means "all defaults"; an explicit `null` or scalar is an error
		const raw: unknown = doc.contents === null ? {} : doc.toJS({ maxAliasCount: 1000 })
		if (hasCycle(raw)) return { ok: false, errors: ['YAML: recursive aliases are not supported'] }
		const result = configSchema.safeParse(raw)
		if (!result.success) return { ok: false, errors: formatIssues(result.error) }
		return { ok: true, config: result.data }
	} catch (e) {
		return { ok: false, errors: [`Config: ${e instanceof Error ? e.message : String(e)}`] }
	}
}

/** The built-in defaults (what an empty config file means) */
export function emptyConfig(): Config {
	const res = parseConfig('')
	if (!res.ok) throw new Error(`Built-in defaults are invalid: ${res.errors.join('; ')}`)
	return res.config
}

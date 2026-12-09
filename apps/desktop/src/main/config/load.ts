import { parse, YAMLParseError } from 'yaml'
import { Config, configSchema, formatIssues } from './schema'

export type ParseResult = { ok: true; config: Config } | { ok: false; errors: string[] }

/** Parse and validate YAML config text. Never throws. */
export function parseConfig(text: string): ParseResult {
	let raw: unknown
	try {
		raw = parse(text, { prettyErrors: true }) ?? {}
	} catch (e) {
		if (e instanceof YAMLParseError) return { ok: false, errors: [`YAML: ${e.message}`] }
		return { ok: false, errors: [String(e)] }
	}
	const result = configSchema.safeParse(raw)
	if (!result.success) return { ok: false, errors: formatIssues(result.error) }
	return { ok: true, config: result.data }
}

/** The built-in defaults (what an empty config file means) */
export function emptyConfig(): Config {
	const res = parseConfig('')
	if (!res.ok) throw new Error(`Built-in defaults are invalid: ${res.errors.join('; ')}`)
	return res.config
}

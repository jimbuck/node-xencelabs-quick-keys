/** The focused window, as reported by the platform's window watcher */
export interface WindowContext {
	/** Executable name without directory or .exe, e.g. "chrome" */
	process: string
	/** Full executable path, when known */
	path: string
	/** Window title */
	title: string
	pid: number
}

/** Everything the status window shows. Sent from main to renderer over IPC. */
export interface EngineState {
	device: {
		connected: boolean
		battery: number | null
		/** Raw device index of the last key pressed (for working out the key map) */
		lastKey: number | null
		lastEvent: string | null
	}
	context: WindowContext | null
	profile: {
		id: string
		name: string
		color: string
		page: number
		pageCount: number
		pageName: string | null
		wheelMode: string
		wheelModeIndex: number
		wheelModeCount: number
		pinned: boolean
	}
	/** Labels for device keys 0..7, by raw device index */
	labels: string[]
	globalRow: number[]
	appRow: number[]
	config: {
		path: string
		errors: string[]
		loadedAt: number | null
	}
	platform: {
		input: string
		window: string
		warnings: string[]
	}
	log: string[]
}

export interface StatusApi {
	getState(): Promise<EngineState>
	onState(cb: (state: EngineState) => void): () => void
	openConfig(): Promise<void>
	openConfigFolder(): Promise<void>
	reloadConfig(): Promise<void>
	togglePin(): Promise<void>
	resetConfig(): Promise<void>
}

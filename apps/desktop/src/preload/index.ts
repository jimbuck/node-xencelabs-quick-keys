import { contextBridge, ipcRenderer, IpcRendererEvent } from 'electron'
import type { EngineState, StatusApi } from '../shared/types'

const api: StatusApi = {
	getState: () => ipcRenderer.invoke('state:get'),
	onState: (cb) => {
		const listener = (_e: IpcRendererEvent, state: EngineState) => cb(state)
		ipcRenderer.on('state', listener)
		return () => ipcRenderer.off('state', listener)
	},
	openConfig: () => ipcRenderer.invoke('config:open'),
	openConfigFolder: () => ipcRenderer.invoke('config:folder'),
	reloadConfig: () => ipcRenderer.invoke('config:reload'),
	togglePin: () => ipcRenderer.invoke('pin:toggle'),
	selectPage: (index) => ipcRenderer.invoke('page:select', index),
	selectWheelMode: (index) => ipcRenderer.invoke('wheel:select', index),
	resetConfig: () => ipcRenderer.invoke('config:reset'),
}

contextBridge.exposeInMainWorld('quickkeys', api)

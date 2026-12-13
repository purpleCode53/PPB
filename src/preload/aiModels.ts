import { ipcRenderer } from 'electron'
import { AI_MODEL_IPC, type AiModelsApi, type AiModelsState } from '@shared/aiModels'

/** `window.browser.aiModels`: each agent's model, shared by all windows. */
export const aiModelsApi: AiModelsApi = {
  get: () => ipcRenderer.invoke(AI_MODEL_IPC.get),
  set: (agent, model) => ipcRenderer.invoke(AI_MODEL_IPC.set, agent, model),
  refresh: (agent) => ipcRenderer.invoke(AI_MODEL_IPC.refresh, agent),
  onChange: (listener) => {
    const handler = (_e: Electron.IpcRendererEvent, state: AiModelsState): void => listener(state)
    ipcRenderer.on(AI_MODEL_IPC.changed, handler)
    return () => ipcRenderer.removeListener(AI_MODEL_IPC.changed, handler)
  }
}

/** Preload：通过 contextBridge 暴露安全的 API */
import { contextBridge, ipcRenderer, IpcRendererEvent } from 'electron'
import type {
  AppInfo,
  AppSettings,
  CookiePoolItem,
  CookieValidateResult,
  FollowingExportFormat,
  FollowingExportProgress,
  FollowingExportResult,
  FollowingLogItem,
  LatencyResult,
  LibraryItem,
  LiveScanResult,
  RateStateInfo,
  TaskInfo,
  TaskOptions
} from '../shared/types'

const api = {
  settings: {
    get: (): Promise<AppSettings> => ipcRenderer.invoke('settings:get'),
    save: (partial: Partial<AppSettings>): Promise<AppSettings> => ipcRenderer.invoke('settings:save', partial),
    chooseDir: (): Promise<string | null> => ipcRenderer.invoke('settings:chooseDir')
  },
  cookie: {
    status: (): Promise<{ hasCookie: boolean; name: string; encryptedAvailable: boolean }> =>
      ipcRenderer.invoke('cookie:status'),
    validate: (raw: string): Promise<CookieValidateResult> => ipcRenderer.invoke('cookie:validate', raw),
    save: (raw: string, name: string): Promise<boolean> => ipcRenderer.invoke('cookie:save', raw, name),
    clear: (): Promise<boolean> => ipcRenderer.invoke('cookie:clear'),
    pool: {
      list: (): Promise<CookiePoolItem[]> => ipcRenderer.invoke('cookie:pool:list'),
      add: (raw: string): Promise<{ ok: boolean; error?: string; screenName?: string; list: CookiePoolItem[] }> =>
        ipcRenderer.invoke('cookie:pool:add', raw),
      remove: (id: string): Promise<CookiePoolItem[]> => ipcRenderer.invoke('cookie:pool:remove', id),
      setActive: (id: string): Promise<CookiePoolItem[]> => ipcRenderer.invoke('cookie:pool:setActive', id)
    }
  },
  net: {
    ping: (): Promise<LatencyResult> => ipcRenderer.invoke('net:ping'),
    rateState: (): Promise<RateStateInfo> => ipcRenderer.invoke('net:rateState')
  },
  tasks: {
    list: (): Promise<TaskInfo[]> => ipcRenderer.invoke('tasks:list'),
    create: (usernames: string[], options: TaskOptions): Promise<TaskInfo[]> =>
      ipcRenderer.invoke('tasks:create', usernames, options),
    pause: (id: string): Promise<void> => ipcRenderer.invoke('tasks:pause', id),
    resume: (id: string): Promise<void> => ipcRenderer.invoke('tasks:resume', id),
    cancel: (id: string): Promise<void> => ipcRenderer.invoke('tasks:cancel', id),
    remove: (id: string): Promise<void> => ipcRenderer.invoke('tasks:remove', id),
    clearFinished: (): Promise<void> => ipcRenderer.invoke('tasks:clearFinished'),
    pauseAll: (): Promise<number> => ipcRenderer.invoke('tasks:pauseAll'),
    resumeAll: (): Promise<number> => ipcRenderer.invoke('tasks:resumeAll'),
    retryFailed: (id: string): Promise<{ ok: boolean; message?: string; total?: number }> =>
      ipcRenderer.invoke('tasks:retryFailed', id)
  },
  live: {
    scanUser: (input: string): Promise<LiveScanResult> => ipcRenderer.invoke('live:scanUser', input)
  },
  following: {
    export: (input: string, format: FollowingExportFormat): Promise<FollowingExportResult> =>
      ipcRenderer.invoke('following:export', input, format),
    cancel: (): Promise<boolean> => ipcRenderer.invoke('following:cancel')
  },
  library: {
    list: (limit?: number): Promise<LibraryItem[]> => ipcRenderer.invoke('library:list', limit),
    openFolder: (dir?: string): Promise<void> => ipcRenderer.invoke('library:openFolder', dir),
    reveal: (path: string): Promise<void> => ipcRenderer.invoke('library:reveal', path),
    openExternal: (url: string): Promise<void> => ipcRenderer.invoke('app:openExternal', url)
  },
  window: {
    minimize: (): void => ipcRenderer.send('window:minimize'),
    toggleMaximize: (): void => ipcRenderer.send('window:toggleMaximize'),
    close: (): void => ipcRenderer.send('window:close')
  },
  app: {
    info: (): Promise<AppInfo> => ipcRenderer.invoke('app:info')
  },
  events: {
    onTasks: (cb: (tasks: TaskInfo[]) => void): (() => void) => {
      const listener = (_e: IpcRendererEvent, tasks: TaskInfo[]): void => cb(tasks)
      ipcRenderer.on('tasks:update', listener)
      return () => ipcRenderer.removeListener('tasks:update', listener)
    },
    onMaximized: (cb: (maximized: boolean) => void): (() => void) => {
      const listener = (_e: IpcRendererEvent, maximized: boolean): void => cb(maximized)
      ipcRenderer.on('window:maximized', listener)
      return () => ipcRenderer.removeListener('window:maximized', listener)
    },
    onFollowingProgress: (cb: (p: FollowingExportProgress) => void): (() => void) => {
      const listener = (_e: IpcRendererEvent, p: FollowingExportProgress): void => cb(p)
      ipcRenderer.on('following:progress', listener)
      return () => ipcRenderer.removeListener('following:progress', listener)
    },
    onFollowingLog: (cb: (item: FollowingLogItem) => void): (() => void) => {
      const listener = (_e: IpcRendererEvent, item: FollowingLogItem): void => cb(item)
      ipcRenderer.on('following:log', listener)
      return () => ipcRenderer.removeListener('following:log', listener)
    }
  }
}

export type RendererApi = typeof api

contextBridge.exposeInMainWorld('api', api)

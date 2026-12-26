/** 全局轻量状态（zustand） */
import { create } from 'zustand'
import { AppSettings, TaskInfo } from '@shared/types'

export type TabKey = 'home' | 'new' | 'live' | 'tasks' | 'library' | 'settings'

export interface ToastItem {
  id: number
  text: string
  kind: 'info' | 'success' | 'error' | 'warn'
}

interface AppState {
  tab: TabKey
  setTab: (t: TabKey) => void

  tasks: TaskInfo[]
  setTasks: (t: TaskInfo[]) => void

  settings: AppSettings | null
  setSettings: (s: AppSettings) => void

  cookie: { hasCookie: boolean; name: string }
  setCookieState: (c: { hasCookie: boolean; name: string }) => void

  libraryVersion: number
  bumpLibrary: () => void

  toasts: ToastItem[]
  pushToast: (text: string, kind?: ToastItem['kind']) => void
  removeToast: (id: number) => void
}

let toastSeq = 1

export const useApp = create<AppState>((set, get) => ({
  tab: 'home',
  setTab: (t) => set({ tab: t }),

  tasks: [],
  setTasks: (t) => set({ tasks: t }),

  settings: null,
  setSettings: (s) => set({ settings: s }),

  cookie: { hasCookie: false, name: '' },
  setCookieState: (c) => set({ cookie: c }),

  libraryVersion: 0,
  bumpLibrary: () => set({ libraryVersion: get().libraryVersion + 1 }),

  toasts: [],
  pushToast: (text, kind = 'info') => {
    const id = toastSeq++
    set({ toasts: [...get().toasts, { id, text, kind }] })
    setTimeout(() => {
      const cur = get().toasts
      if (cur.some((t) => t.id === id)) {
        set({ toasts: cur.filter((t) => t.id !== id) })
      }
    }, kind === 'error' ? 5200 : 3200)
  },
  removeToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) })
}))

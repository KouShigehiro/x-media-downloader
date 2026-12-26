import { useEffect, useRef } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { useApp } from '@renderer/lib/store'
import { useFocusEngine, focusFirst } from '@renderer/lib/focus'
import TitleBar from '@renderer/components/TitleBar'
import Toasts from '@renderer/components/Toasts'
import Home from '@renderer/pages/Home'
import NewTask from '@renderer/pages/NewTask'
import Live from '@renderer/pages/Live'
import Tasks from '@renderer/pages/Tasks'
import Library from '@renderer/pages/Library'
import Settings from '@renderer/pages/Settings'
import { TaskInfo } from '@shared/types'

export default function App(): JSX.Element {
  const tab = useApp((s) => s.tab)
  const setTasks = useApp((s) => s.setTasks)
  const setSettings = useApp((s) => s.setSettings)
  const setCookieState = useApp((s) => s.setCookieState)
  const pushToast = useApp((s) => s.pushToast)
  const bumpLibrary = useApp((s) => s.bumpLibrary)

  const scrollRef = useRef<HTMLDivElement>(null)
  const prevStatusRef = useRef<Map<string, string>>(new Map())

  useFocusEngine(scrollRef)

  /* ---------- 初始化：加载设置 / Cookie 状态 / 任务 ---------- */
  useEffect(() => {
    void (async () => {
      const [settings, cookie, tasks] = await Promise.all([
        window.api.settings.get(),
        window.api.cookie.status(),
        window.api.tasks.list()
      ])
      setSettings(settings)
      setCookieState({ hasCookie: cookie.hasCookie, name: cookie.name })
      setTasks(tasks)
    })()

    const unsub = window.api.events.onTasks((tasks) => {
      // 状态翻转提示 & 媒体库刷新
      const prev = prevStatusRef.current
      for (const t of tasks as TaskInfo[]) {
        const before = prev.get(t.id)
        if (before && before !== t.status) {
          const label = t.options.mode === 'live' ? '直播任务' : `@${t.usernames[0]} 的任务`
          if (t.status === 'completed') {
            pushToast(`${label}已完成：下载 ${t.progress.downloaded}，跳过 ${t.progress.skipped}`, 'success')
            bumpLibrary()
          } else if (t.status === 'failed') {
            pushToast(`${label}失败：${t.error || '未知错误'}`, 'error')
            bumpLibrary()
          }
        }
        prev.set(t.id, t.status)
      }
      setTasks(tasks)
    })
    return unsub
  }, [setSettings, setCookieState, setTasks, pushToast, bumpLibrary])

  /* ---------- 页面切换后聚焦第一个可聚焦元素 ---------- */
  useEffect(() => {
    const t = setTimeout(() => {
      focusFirst(scrollRef.current)
    }, 120)
    return () => clearTimeout(t)
  }, [tab])

  /* ---------- Esc：输入框失焦（对话框内部的 Esc 由 Modal 处理） ---------- */
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      const el = document.activeElement as HTMLElement | null
      if (el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT')) {
        el.blur()
        focusFirst(scrollRef.current)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const page = {
    home: <Home />,
    new: <NewTask />,
    live: <Live />,
    tasks: <Tasks />,
    library: <Library />,
    settings: <Settings />
  }[tab]

  return (
    <div className="app-shell">
      <TitleBar />
      <div className="page-scroll" ref={scrollRef}>
        <AnimatePresence mode="wait">
          <motion.div
            key={tab}
            initial={{ opacity: 0, y: 26, scale: 0.992 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -18, scale: 0.996 }}
            transition={{ type: 'spring', stiffness: 320, damping: 34, mass: 0.9 }}
          >
            {page}
          </motion.div>
        </AnimatePresence>
      </div>
      <Toasts />
    </div>
  )
}

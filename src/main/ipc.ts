/** IPC 路由：渲染层与主进程核心模块的桥梁 */
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { promises as fsp } from 'fs'
import { join } from 'path'
import {
  AppInfo,
  AppSettings,
  CookiePoolItem,
  FollowingExportFormat,
  FollowingExportResult,
  LibraryItem,
  LiveScanResult,
  TaskOptions,
  IMAGE_EXTS,
  VIDEO_EXTS
} from '../shared/types'
import {
  addPoolCookie,
  getAccountCookie,
  getCookie,
  getSettings,
  removePoolCookie,
  saveSettings,
  setActiveCookieId,
  setCookie
} from './core/settings'
import { validateCookie } from './core/auth'
import { getRateState, pingLatency, resetHttpClients, resetRateState } from './core/xClient'
import { invalidateEndpoints } from './core/endpoints'
import { scanUserBroadcasts } from './core/liveSource'
import { followingExporter } from './core/followingExport'
import { TaskManager } from './core/taskManager'

export function registerIpc(mainWindow: BrowserWindow, taskManager: TaskManager): void {
  const send = (channel: string, ...args: unknown[]): void => {
    if (!mainWindow.isDestroyed()) mainWindow.webContents.send(channel, ...args)
  }

  taskManager.on('change', (tasks) => send('tasks:update', tasks))

  mainWindow.on('maximize', () => send('window:maximized', true))
  mainWindow.on('unmaximize', () => send('window:maximized', false))

  /* ---------------- 设置 ---------------- */

  ipcMain.handle('settings:get', () => getSettings())

  ipcMain.handle('settings:save', (_e, partial: Partial<AppSettings>) => {
    const before = getSettings()
    const saved = saveSettings(partial)
    // 网络相关配置变化时重置客户端与接口缓存
    if (
      before.proxyUrl !== saved.proxyUrl ||
      before.minSleepMs !== saved.minSleepMs ||
      before.sleepMultiplier !== saved.sleepMultiplier ||
      before.requestTimeoutMs !== saved.requestTimeoutMs
    ) {
      resetHttpClients()
      invalidateEndpoints()
    }
    return saved
  })

  ipcMain.handle('settings:chooseDir', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择下载保存目录',
      properties: ['openDirectory', 'createDirectory']
    })
    if (res.canceled || res.filePaths.length === 0) return null
    return res.filePaths[0]
  })

  /* ---------------- Cookie ---------------- */

  ipcMain.handle('cookie:status', () => {
    const s = getSettings()
    const activeId = s.activeCookieId || 'primary'
    const active = activeId === 'primary' ? null : (s.cookiePool || []).find((a) => a.id === activeId)
    return {
      hasCookie: !!getCookie(),
      name: active ? active.name : s.cookieName || '',
      encryptedAvailable: true
    }
  })

  ipcMain.handle('cookie:validate', async (_e, raw: string) => {
    return validateCookie(raw || '')
  })

  ipcMain.handle('cookie:save', (_e, raw: string, name: string) => {
    setCookie(raw || '')
    saveSettings({ cookieName: name || '' })
    resetHttpClients()
    return true
  })

  ipcMain.handle('cookie:clear', () => {
    setCookie('')
    saveSettings({ cookieName: '' })
    return true
  })

  /* ---------------- Cookie 池（多账号） ---------------- */

  const buildPoolList = (): CookiePoolItem[] => {
    const s = getSettings()
    const activeId = s.activeCookieId || 'primary'
    const primary: CookiePoolItem = {
      id: 'primary',
      name: s.cookieName || '主账号',
      isPrimary: true,
      active: activeId === 'primary',
      hasCookie: !!getAccountCookie('primary')
    }
    const pooled = (s.cookiePool || []).map((a) => ({
      id: a.id,
      name: a.name,
      isPrimary: false,
      active: activeId === a.id,
      hasCookie: !!getAccountCookie(a.id)
    }))
    return [primary, ...pooled]
  }

  ipcMain.handle('cookie:pool:list', () => buildPoolList())

  ipcMain.handle('cookie:pool:add', async (_e, raw: string) => {
    const result = await validateCookie(raw || '')
    if (!result.ok) {
      return { ok: false, error: result.error || 'Cookie 验证失败', list: buildPoolList() }
    }
    addPoolCookie(raw, result.screenName || '未命名账号')
    resetRateState()
    return { ok: true, screenName: result.screenName, list: buildPoolList() }
  })

  ipcMain.handle('cookie:pool:remove', (_e, id: string) => {
    removePoolCookie(id || '')
    return buildPoolList()
  })

  ipcMain.handle('cookie:pool:setActive', (_e, id: string) => {
    setActiveCookieId(id || 'primary')
    resetRateState()
    return buildPoolList()
  })

  /* ---------------- 网络状态 ---------------- */

  ipcMain.handle('net:ping', () => pingLatency())

  ipcMain.handle('net:rateState', () => getRateState())

  /* ---------------- 任务 ---------------- */

  ipcMain.handle('tasks:list', () => taskManager.list())

  ipcMain.handle('tasks:create', (_e, usernames: string[], options: TaskOptions) => {
    return taskManager.create(usernames || [], options)
  })

  ipcMain.handle('tasks:pause', (_e, id: string) => taskManager.pause(id))
  ipcMain.handle('tasks:resume', (_e, id: string) => taskManager.resume(id))
  ipcMain.handle('tasks:cancel', (_e, id: string) => taskManager.cancel(id))
  ipcMain.handle('tasks:remove', (_e, id: string) => taskManager.remove(id))
  ipcMain.handle('tasks:clearFinished', () => taskManager.clearFinished())
  ipcMain.handle('tasks:pauseAll', () => taskManager.pauseAll())
  ipcMain.handle('tasks:resumeAll', () => taskManager.resumeAll())
  ipcMain.handle('tasks:retryFailed', (_e, id: string) => taskManager.retryFailed(id))

  /* ---------------- 直播 ---------------- */

  ipcMain.handle('live:scanUser', async (_e, input: string): Promise<LiveScanResult> => {
    try {
      const r = await scanUserBroadcasts(input || '')
      return { ok: true, ...r }
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) }
    }
  })

  /* ---------------- 关注列表导出 ---------------- */

  ipcMain.handle(
    'following:export',
    async (_e, input: string, format: FollowingExportFormat): Promise<FollowingExportResult> => {
      const screenName = (input || '').trim().replace(/^@+/, '')
      if (!/^[A-Za-z0-9_]{1,15}$/.test(screenName)) {
        return { ok: false, message: '请输入有效的 X 用户名（1-15 位字母、数字或下划线）' }
      }
      if (!getCookie()) return { ok: false, message: '尚未配置 Cookie，请先在「设置」中添加账号' }
      if (followingExporter.running) return { ok: false, message: '已有导出任务正在进行中，请等待其完成或先取消' }
      // 导出（锁推探测时）会切换账号 Cookie 与限速状态，避免与运行中的下载任务相互干扰
      if (taskManager.list().some((t) => t.status === 'running')) {
        return { ok: false, message: '有下载任务正在运行：请先暂停或等待其完成后再导出' }
      }
      const fmt: FollowingExportFormat = format === 'xlsx' ? 'xlsx' : 'txt'
      return followingExporter.export(screenName, fmt, {
        chooseDestPath: async (canonicalName) => {
          const d = new Date()
          const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(
            d.getDate()
          ).padStart(2, '0')}`
          const res = await dialog.showSaveDialog(mainWindow, {
            title: '保存关注列表',
            defaultPath: join(app.getPath('downloads'), `关注列表_@${canonicalName}_${stamp}.${fmt}`),
            filters:
              fmt === 'xlsx'
                ? [{ name: 'Excel 工作簿 (*.xlsx)', extensions: ['xlsx'] }]
                : [{ name: '文本文件 (*.txt)', extensions: ['txt'] }]
          })
          if (res.canceled || !res.filePath) return null
          return res.filePath
        },
        onProgress: (p) => send('following:progress', p),
        onLog: (level, message) => send('following:log', { level, msg: message, t: Date.now() })
      })
    }
  )

  ipcMain.handle('following:cancel', () => {
    followingExporter.cancel()
    return true
  })

  /* ---------------- 媒体库 ---------------- */

  const libCache = new Map<string, { at: number; items: LibraryItem[] }>()

  ipcMain.handle('library:list', async (_e, limit = 500): Promise<LibraryItem[]> => {
    const dir = getSettings().downloadDir
    const cached = libCache.get(dir)
    if (cached && Date.now() - cached.at < 15000) return cached.items.slice(0, limit)

    const items: LibraryItem[] = []
    const imageSet = new Set(IMAGE_EXTS)
    const videoSet = new Set(VIDEO_EXTS)

    const walk = async (d: string, depth: number): Promise<void> => {
      if (depth > 4 || items.length > 3000) return
      let entries
      try {
        entries = await fsp.readdir(d, { withFileTypes: true })
      } catch {
        return
      }
      for (const ent of entries) {
        const full = join(d, ent.name)
        if (ent.isDirectory()) {
          await walk(full, depth + 1)
        } else if (ent.isFile()) {
          const dotIdx = ent.name.lastIndexOf('.')
          if (dotIdx < 0) continue
          const ext = ent.name.slice(dotIdx).toLowerCase()
          const isImage = imageSet.has(ext)
          const isVideo = videoSet.has(ext)
          if (!isImage && !isVideo) continue
          try {
            const st = await fsp.stat(full)
            items.push({
              path: full,
              name: ent.name,
              size: st.size,
              mtime: st.mtimeMs,
              type: isImage ? 'image' : 'video'
            })
          } catch {
            /* ignore */
          }
        }
      }
    }

    await walk(dir, 0)
    items.sort((a, b) => b.mtime - a.mtime)
    libCache.set(dir, { at: Date.now(), items })
    return items.slice(0, limit)
  })

  ipcMain.handle('library:openFolder', async (_e, dir?: string) => {
    const target = dir || getSettings().downloadDir
    await fsp.mkdir(target, { recursive: true }).catch(() => undefined)
    shell.openPath(target)
  })

  ipcMain.handle('library:reveal', (_e, path: string) => {
    shell.showItemInFolder(path)
  })

  ipcMain.handle('app:openExternal', (_e, url: string) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url)
  })

  /* ---------------- 窗口 ---------------- */

  ipcMain.on('window:minimize', () => mainWindow.minimize())
  ipcMain.on('window:toggleMaximize', () => {
    if (mainWindow.isMaximized()) mainWindow.unmaximize()
    else mainWindow.maximize()
  })
  ipcMain.on('window:close', () => mainWindow.close())

  /* ---------------- 应用信息 ---------------- */

  ipcMain.handle('app:info', (): AppInfo => {
    const { app } = require('electron') as typeof import('electron')
    return {
      version: app.getVersion(),
      electronVersion: process.versions.electron,
      downloadDir: getSettings().downloadDir
    }
  })
}

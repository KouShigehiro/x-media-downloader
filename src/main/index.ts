/** Electron 主进程入口 */
import { app, BrowserWindow, Menu, nativeImage, protocol, Tray } from 'electron'
import { createReadStream, existsSync, statSync } from 'fs'
import { extname, join } from 'path'
import { Readable } from 'stream'
import { registerIpc } from './ipc'
import { TaskManager } from './core/taskManager'
import { getSettings, saveSettings } from './core/settings'
import { runUserMediaProbe } from './core/probe'
import trayIconPath from '../../resources/tray-icon.png?asset'

let mainWindow: BrowserWindow | null = null
let taskManager: TaskManager | null = null
/** 系统托盘（常驻后台运行） */
let tray: Tray | null = null
/** 真正退出标志（托盘退出 / 用户选择退出时置 true，close 事件放行） */
let isQuitting = false
/** 关闭确认对话框（同一时间仅一个） */
let closePrompt: BrowserWindow | null = null
/** 本次会话是否已提示过「已最小化到托盘」 */
let trayTipShown = false

const MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska'
}

/** 注册 media:// 协议（支持 Range，用于媒体库预览与视频播放） */
function registerMediaProtocol(): void {
  protocol.handle('media', async (request) => {
    try {
      const url = new URL(request.url)
      const filePath = decodeURIComponent(url.pathname.replace(/^\//, ''))
      if (!filePath || !existsSync(filePath)) {
        return new Response('Not Found', { status: 404 })
      }
      const st = statSync(filePath)
      const total = st.size
      const mime = MIME[extname(filePath).toLowerCase()] || 'application/octet-stream'
      const range = request.headers.get('range')

      const fileStreamToWeb = (start: number, end: number): ReadableStream =>
        Readable.toWeb(createReadStream(filePath, { start, end })) as unknown as ReadableStream

      if (range) {
        const m = range.match(/bytes=(\d*)-(\d*)/)
        if (m) {
          const start = m[1] ? parseInt(m[1], 10) : 0
          const end = m[2] ? Math.min(parseInt(m[2], 10), total - 1) : total - 1
          if (start >= total || start > end) {
            return new Response(null, {
              status: 416,
              headers: { 'Content-Range': `bytes */${total}` }
            })
          }
          return new Response(fileStreamToWeb(start, end), {
            status: 206,
            headers: {
              'Content-Type': mime,
              'Content-Length': String(end - start + 1),
              'Content-Range': `bytes ${start}-${end}/${total}`,
              'Accept-Ranges': 'bytes'
            }
          })
        }
      }

      return new Response(fileStreamToWeb(0, total - 1), {
        status: 200,
        headers: {
          'Content-Type': mime,
          'Content-Length': String(total),
          'Accept-Ranges': 'bytes'
        }
      })
    } catch (err) {
      return new Response(`Error: ${(err as Error).message}`, { status: 500 })
    }
  })
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1080,
    minHeight: 680,
    show: false,
    frame: false,
    backgroundColor: '#000000',
    title: 'X 媒体下载器',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true
    }
  })

  mainWindow.on('ready-to-show', () => {
    // 调试开关：--hidden 启动后不显示主窗口（自动化验证时不打扰用户）
    if (process.argv.includes('--hidden')) return
    mainWindow?.show()
  })

  // 关闭窗口：按用户设置分流（最小化到托盘 / 每次询问 / 直接退出），
  // 避免误关窗口导致正在运行的下载任务被中断
  mainWindow.on('close', (e) => {
    if (isQuitting) return
    e.preventDefault()
    const action = getSettings().closeAction || 'ask'
    if (action === 'quit') {
      quitApp()
      return
    }
    if (action === 'tray') {
      hideMainWindow()
      return
    }
    showClosePrompt()
  })

  mainWindow.on('show', () => refreshTrayMenu())
  mainWindow.on('hide', () => refreshTrayMenu())

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    mainWindow.loadURL(devUrl)
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

// 单实例锁：重复启动时聚焦已有窗口，避免出现多个托盘图标与任务数据竞争
const gotSingleInstance = app.requestSingleInstanceLock()
if (!gotSingleInstance) {
  app.quit()
} else {
  app.on('second-instance', () => showMainWindow())
}

/* ---------------- 系统托盘与窗口显隐 ---------------- */

/** 显示主窗口（从托盘恢复 / 重复启动时聚焦） */
function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

/** 隐藏主窗口到托盘（后台继续运行下载任务） */
function hideMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.hide()
  // 首次隐藏时用气泡提示告知程序仍在后台运行
  if (!trayTipShown && tray) {
    trayTipShown = true
    try {
      tray.displayBalloon({
        title: 'X 媒体下载器仍在后台运行',
        content: '下载任务会继续进行；单击右下角托盘图标可恢复主窗口。'
      })
    } catch {
      /* 部分系统不支持气泡提示 */
    }
  }
}

/** 真正退出应用（close 事件放行，沿用在途任务清理逻辑） */
function quitApp(): void {
  isQuitting = true
  app.quit()
}

/** 重建托盘右键菜单（显示/隐藏文案跟随主窗口可见状态） */
function refreshTrayMenu(): void {
  if (!tray) return
  const visible = !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: visible ? '隐藏主窗口' : '显示主窗口',
        click: () => (visible ? hideMainWindow() : showMainWindow())
      },
      { type: 'separator' },
      { label: '退出程序', click: () => quitApp() }
    ])
  )
}

function createTray(): void {
  if (tray) return
  const icon = nativeImage.createFromPath(trayIconPath)
  if (process.argv.includes('--tray-info')) {
    console.log('[TRAY_ICON]', JSON.stringify({ path: trayIconPath, empty: icon.isEmpty(), size: icon.getSize() }))
  }
  tray = new Tray(icon)
  tray.setToolTip('X 媒体下载器（单击显示主窗口）')
  refreshTrayMenu()
  // 左键单击：隐藏/最小化时直接恢复并聚焦主窗口；已可见时仅置前（常规行为）。
  // showMainWindow 内部复用现有窗口，不会重复创建
  tray.on('click', () => {
    if (
      mainWindow &&
      !mainWindow.isDestroyed() &&
      mainWindow.isVisible() &&
      !mainWindow.isMinimized()
    ) {
      mainWindow.focus()
      return
    }
    showMainWindow()
  })
  tray.on('double-click', () => showMainWindow())
}

/* ---------------- 关闭确认对话框（最小化到托盘 / 退出） ---------------- */

/** 对话框页面：深色渐变风格；用户选择结果通过改写页面标题（xmd-close:...）回传主进程 */
const CLOSE_PROMPT_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>提示</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; user-select: none; }
  html { width: 100%; height: 100%; overflow: hidden; }
  /* 圆角由 Windows 11 DWM 系统裁切（与主窗口同款），页面自身铺满窗口即可 */
  body {
    width: 100%;
    height: 100%;
    margin: 0;
    display: flex;
    flex-direction: column;
    padding: 28px 32px 26px;
    background: linear-gradient(148deg, #4a3152 0%, #362650 30%, #261c39 68%, #1f1830 100%);
    font-family: "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Segoe UI", sans-serif;
    color: #f5f5f7;
    -webkit-font-smoothing: antialiased;
    animation: fadein 0.14s ease-out;
  }
  @keyframes fadein { from { opacity: 0; } to { opacity: 1; } }
  h1 { font-size: 20px; font-weight: 500; color: #fff; }
  .desc { margin-top: 16px; font-size: 15px; color: #ececf1; }
  .radios { display: flex; align-items: center; gap: 46px; margin-top: 26px; }
  .opt { display: flex; align-items: center; gap: 10px; font-size: 15px; cursor: pointer; }
  .radio {
    width: 21px; height: 21px; border-radius: 50%;
    border: 2px solid #8a8798;
    display: inline-flex; align-items: center; justify-content: center;
    transition: border-color 0.12s;
  }
  .opt.on .radio { border-color: #0a84ff; }
  .opt.on .radio::after { content: ""; width: 11px; height: 11px; border-radius: 50%; background: #0a84ff; }
  .divider { height: 1px; background: rgba(255, 255, 255, 0.16); margin: 26px 0 20px; }
  .remember { display: flex; align-items: center; gap: 11px; font-size: 14.5px; color: #ececf1; cursor: pointer; }
  .checkbox {
    width: 20px; height: 20px; border-radius: 5px;
    border: 2px solid #8a8798; position: relative;
    transition: background 0.12s, border-color 0.12s;
  }
  .remember.on .checkbox { background: #0a84ff; border-color: #0a84ff; }
  .remember.on .checkbox::after {
    content: ""; position: absolute; left: 5px; top: 2px;
    width: 5px; height: 9px;
    border: solid #fff; border-width: 0 2px 2px 0;
    transform: rotate(45deg);
  }
  .buttons { margin-top: auto; display: flex; gap: 16px; }
  button {
    flex: 1; height: 46px; border: none; border-radius: 9px;
    font-size: 16.5px; font-family: inherit; cursor: pointer;
  }
  button:focus { outline: none; }
  .ok { background: #0a84ff; color: #fff; }
  .ok:hover { background: #2b93ff; }
  .ok:active { background: #0974e0; }
  .cancel { background: #3b3646; color: #ececf1; }
  .cancel:hover { background: #46405a; }
  .cancel:active { background: #332e40; }
</style>
</head>
<body>
  <h1>提示</h1>
  <div class="desc">请选择主窗口关闭时您希望执行的操作</div>
  <div class="radios">
    <div class="opt on" id="opt-tray"><span class="radio"></span>最小化至系统托盘</div>
    <div class="opt" id="opt-quit"><span class="radio"></span>退出应用程序</div>
  </div>
  <div class="divider"></div>
  <div class="remember" id="remember"><span class="checkbox"></span>记住我的选择并不再询问</div>
  <div class="buttons">
    <button class="ok" id="btn-ok">确定</button>
    <button class="cancel" id="btn-cancel">取消</button>
  </div>
  <script>
    var action = 'tray'
    var remember = false
    var optTray = document.getElementById('opt-tray')
    var optQuit = document.getElementById('opt-quit')
    var rememberEl = document.getElementById('remember')
    function pick(a) {
      action = a
      optTray.classList.toggle('on', a === 'tray')
      optQuit.classList.toggle('on', a === 'quit')
    }
    function submit(result) {
      document.title = 'xmd-close:' + result
    }
    optTray.addEventListener('click', function () { pick('tray') })
    optQuit.addEventListener('click', function () { pick('quit') })
    rememberEl.addEventListener('click', function () {
      remember = !remember
      rememberEl.classList.toggle('on', remember)
    })
    document.getElementById('btn-ok').addEventListener('click', function () {
      submit(action + '|' + (remember ? '1' : '0'))
    })
    document.getElementById('btn-cancel').addEventListener('click', function () { submit('cancel') })
    window.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') submit('cancel')
      else if (e.key === 'Enter') submit(action + '|' + (remember ? '1' : '0'))
    })
  </script>
</body>
</html>`

/**
 * 弹出关闭确认对话框（无边框、模态、置顶；同一时间仅一个）。
 * 圆角采用 Windows 11 DWM 系统圆角（roundedCorners，与主窗口一致）；
 * 不使用 transparent 窗口——透明方案在部分环境（远程桌面/合成设置）下
 * alpha 不生效，窗口四角会渲染出矩形残影。
 */
function showClosePrompt(): void {
  if (closePrompt && !closePrompt.isDestroyed()) {
    closePrompt.focus()
    return
  }
  const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined
  closePrompt = new BrowserWindow({
    width: 520,
    height: 340,
    useContentSize: true,
    parent,
    modal: !!parent,
    show: false,
    frame: false,
    roundedCorners: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    backgroundColor: '#2e2340',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
  })
  closePrompt.once('ready-to-show', () => closePrompt?.show())
  closePrompt.on('closed', () => {
    closePrompt = null
  })
  closePrompt.webContents.on('page-title-updated', (_e, title) => {
    if (!title.startsWith('xmd-close:')) return
    finishClosePrompt(title.slice('xmd-close:'.length))
  })
  closePrompt.loadURL('data:text/html;charset=UTF-8,' + encodeURIComponent(CLOSE_PROMPT_HTML))
}

/** 处理对话框结果：cancel=不关闭窗口；tray=最小化到托盘；quit=退出程序（1=同时记住选择） */
function finishClosePrompt(payload: string): void {
  const dlg = closePrompt
  closePrompt = null
  if (dlg && !dlg.isDestroyed()) dlg.destroy()
  if (payload === 'cancel') return
  const [action, remember] = payload.split('|')
  if (action === 'quit') {
    if (remember === '1') saveSettings({ closeAction: 'quit' })
    quitApp()
  } else {
    if (remember === '1') saveSettings({ closeAction: 'tray' })
    hideMainWindow()
  }
}

// media:// 协议需在 app ready 之前声明特权
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'media',
    privileges: {
      standard: false,
      stream: true,
      supportFetchAPI: true,
      bypassCSP: true
    }
  }
])

app.whenReady().then(() => {
  if (!gotSingleInstance) return

  // 调试开关：--probe-usermedia=<用户名> 逐页探测 UserMedia 时间线（诊断深翻行为，完成后自动退出）
  const probeArg = process.argv.find((a) => a.startsWith('--probe-usermedia='))
  if (probeArg) {
    void runUserMediaProbe(probeArg.slice('--probe-usermedia='.length))
    return
  }

  registerMediaProtocol()

  taskManager = new TaskManager()
  createWindow()
  if (mainWindow) registerIpc(mainWindow, taskManager)
  createTray()

  // 调试开关：--show-close-prompt 直接弹出关闭确认对话框（验证样式）；--tray-info 打印托盘图标状态
  if (process.argv.includes('--show-close-prompt')) {
    setTimeout(() => showClosePrompt(), 800)
  }
  if (process.argv.includes('--tray-info')) {
    setTimeout(() => {
      if (tray) console.log('[TRAY_INFO]', JSON.stringify(tray.getBounds()))
    }, 1500)
  }
  // 调试开关：--resume-task=<关键字> 启动后自动继续 id / 用户名匹配的已暂停任务（自动化验证用）
  const resumeArg = process.argv.find((a) => a.startsWith('--resume-task='))
  if (resumeArg) {
    const keyword = resumeArg.slice('--resume-task='.length).toLowerCase()
    const tm = taskManager
    setTimeout(() => {
      if (!keyword) return
      for (const t of tm.list()) {
        if (t.status !== 'paused') continue
        const hay = (t.id + ',' + t.usernames.join(',')).toLowerCase()
        if (hay.includes(keyword)) tm.resume(t.id)
      }
    }, 2000)
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

// 托盘常驻：窗口全部关闭时保持运行（下载不中断）；退出统一走托盘菜单或关闭确认「退出应用程序」
app.on('window-all-closed', () => {})

app.on('before-quit', async (e) => {
  if (taskManager?.isBusy()) {
    e.preventDefault()
    await taskManager.stopAll()
    app.exit(0)
  }
})

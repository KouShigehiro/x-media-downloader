/** 任务管理器：任务创建、队列调度、进度推送、持久化 */
import { EventEmitter } from 'events'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import {
  AppSettings,
  FailedMediaItem,
  SEGMENT_STEP_LABELS,
  TaskInfo,
  TaskLogItem,
  TaskOptions,
  TaskProgress,
  TaskStatus
} from '../../shared/types'
import { getAccountCookie, getCookieOverride, getSettings, setCookieOverride } from './settings'
import { fetchUserMediaPage, ParsedTweet, resolveUser, ResolvedUser } from './userMedia'
import { buildDestPath } from './naming'
import { ConcurrencyQueue, downloadFile, DownloadResult } from './downloader'
import { downloadHls } from './hls'
import { cleanLiveSources, liveSourceLabel, resolveLiveSource, ResolvedLive } from './liveSource'
import { resetRateState, XApiError } from './xClient'
import { sleep } from './util'
import {
  buildSegments,
  buildSegmentQuery,
  DateSegment,
  fetchSearchPage,
  parseDateStr,
  shouldSplitSegment,
  splitSegment,
  toDateStr,
  tweetTimeMs
} from './search'

/** 自适应拆分最大深度（防止极端情况下无限细分） */
const MAX_SPLIT_DEPTH = 6
/** 未能获取注册时间时的兜底开始日期（X 第一条推文发布于 2006-03-21） */
const FALLBACK_START_DATE = '2006-03-21'
/** latest 媒体时间线：连续多少页无内容后视为已扫描到底（X 除给空 cursor 外，也可能返回空页标记结束） */
const MAX_LATEST_EMPTY_PAGES = 3

/** 推文 id 比较（雪花 id 为纯数字字符串，长度不同时短者小，同长时字典序即数值序） */
export function tweetIdLE(a: string, b: string): boolean {
  if (a.length !== b.length) return a.length < b.length
  return a <= b
}

function newProgress(usersTotal: number): TaskProgress {
  return {
    usersTotal,
    usersDone: 0,
    scannedTweets: 0,
    mediaFound: 0,
    downloaded: 0,
    skipped: 0,
    failed: 0,
    bytesDownloaded: 0,
    currentUser: '',
    segmentsTotal: 0,
    segmentsDone: 0,
    currentRange: '',
    effectiveStart: '',
    speedBps: 0
  }
}

/** 任务运行上下文（下载队列与任务内去重集合，两种模式共用） */
interface TaskRunContext {
  task: TaskInfo
  settings: AppSettings
  queue: ConcurrencyQueue
  pendingDownloads: Array<Promise<void>>
  seen: Set<string>
}

export class TaskManager extends EventEmitter {
  private tasks: TaskInfo[] = []
  private saveTimer: NodeJS.Timeout | null = null
  private running = false
  private current: TaskInfo | null = null
  private abortController: AbortController | null = null
  private pauseFlag = false
  /** 下载速度采样（8 秒滑动窗口，每秒刷新） */
  private speedTimer: NodeJS.Timeout | null = null
  private speedSamples: Array<{ t: number; b: number }> = []

  constructor() {
    super()
    this.load()
  }

  /* ---------------- 持久化 ---------------- */

  private tasksPath(): string {
    return join(app.getPath('userData'), 'tasks.json')
  }

  private load(): void {
    try {
      if (existsSync(this.tasksPath())) {
        const raw = JSON.parse(readFileSync(this.tasksPath(), 'utf-8')) as TaskInfo[]
        if (Array.isArray(raw)) {
          for (const t of raw) {
            // 兼容旧版本任务数据：补齐新增字段
            t.progress = { ...newProgress(1), ...(t.progress || {}) }
            t.failedItems = Array.isArray(t.failedItems) ? t.failedItems : []
            // 口径校正：失败数 = 可重试的失败明细数（旧数据可能因中断 / 历史版本产生偏差）
            t.progress.failed = t.failedItems.length
            const oldOpts = (t.options || {}) as Partial<TaskOptions>
            t.options = { ...oldOpts, mode: oldOpts.mode || 'latest' } as TaskOptions
            // 重启后：运行中/等待中的任务恢复为暂停，避免抢占
            if (t.status === 'running' || t.status === 'pending') {
              t.status = 'paused'
              t.logs = t.logs || []
              t.logs.push({ t: Date.now(), level: 'warn', msg: '软件重启，任务已自动暂停，可手动继续' })
            }
            t.logs = t.logs || []
          }
          this.tasks = raw
        }
      }
    } catch {
      this.tasks = []
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      this.doSave()
    }, 1500)
  }

  private doSave(): void {
    try {
      writeFileSync(this.tasksPath(), JSON.stringify(this.tasks), 'utf-8')
    } catch {
      /* ignore */
    }
  }

  /* ---------------- 对外 API ---------------- */

  list(): TaskInfo[] {
    return this.tasks
  }

  create(usernames: string[], options: TaskOptions): TaskInfo[] {
    const isLive = options.mode === 'live'
    const cleaned = isLive
      ? cleanLiveSources(usernames)
      : Array.from(
          new Set(
            usernames
              .map((u) => normalizeUsername(u))
              .filter((u): u is string => !!u)
          )
        )
    if (cleaned.length === 0) {
      throw new Error(isLive ? '请输入至少一个有效的直播链接' : '请输入至少一个有效的用户名')
    }
    const now = Date.now()
    const created: TaskInfo[] = cleaned.map((u, i) => ({
      id: `${now}_${i}_${Math.random().toString(36).slice(2, 8)}`,
      createdAt: now + i,
      updatedAt: now + i,
      usernames: [u],
      options: { ...options },
      status: 'pending',
      progress: newProgress(1),
      failedItems: [],
      logs: [
        {
          t: now,
          level: 'info',
          msg: isLive
            ? `直播任务已创建，等待执行（${liveSourceLabel(u)}）`
            : `任务已创建，等待执行（@${u}）`
        }
      ]
    }))
    // 越靠前的任务越先执行
    this.tasks = [...created, ...this.tasks]
    this.scheduleSave()
    this.emitChange()
    void this.pump()
    return created
  }

  pause(id: string): void {
    const t = this.tasks.find((x) => x.id === id)
    if (!t) return
    if (t.status === 'running' || t.status === 'pending') {
      t.status = 'paused'
      t.updatedAt = Date.now()
      if (this.current?.id === id) this.pauseFlag = true
      this.pushLog(t, 'warn', '任务已暂停')
      this.scheduleSave()
      this.emitChange()
    }
  }

  resume(id: string): void {
    const t = this.tasks.find((x) => x.id === id)
    if (!t) return
    if (t.status === 'paused' || t.status === 'failed' || t.status === 'canceled') {
      t.status = 'pending'
      t.error = undefined
      t.updatedAt = Date.now()
      this.pushLog(t, 'info', '任务已加入队列')
      this.scheduleSave()
      this.emitChange()
      void this.pump()
    }
  }

  cancel(id: string): void {
    const t = this.tasks.find((x) => x.id === id)
    if (!t) return
    if (t.status === 'running' && this.current?.id === id) {
      this.abortController?.abort()
      this.pauseFlag = true
    }
    if (['pending', 'paused', 'running'].includes(t.status)) {
      t.status = 'canceled'
      t.updatedAt = Date.now()
      this.pushLog(t, 'warn', '任务已取消')
      this.scheduleSave()
      this.emitChange()
    }
  }

  remove(id: string): void {
    const t = this.tasks.find((x) => x.id === id)
    if (!t) return
    if (t.status === 'running' && this.current?.id === id) {
      this.abortController?.abort()
      this.pauseFlag = true
    }
    this.tasks = this.tasks.filter((x) => x.id !== id)
    this.scheduleSave()
    this.emitChange()
  }

  clearFinished(): void {
    this.tasks = this.tasks.filter((t) =>
      ['running', 'pending', 'paused'].includes(t.status)
    )
    this.scheduleSave()
    this.emitChange()
  }

  /** 批量暂停：暂停所有运行中与等待中的任务（复用单个 pause 的状态守卫），返回处理数量 */
  pauseAll(): number {
    const targets = this.tasks.filter((t) => t.status === 'running' || t.status === 'pending')
    for (const t of targets) {
      this.pause(t.id)
    }
    return targets.length
  }

  /** 批量继续：继续所有已暂停 / 失败 / 已取消的任务（复用单个 resume，入队后由串行调度依次执行），返回处理数量 */
  resumeAll(): number {
    const targets = this.tasks.filter((t) =>
      ['paused', 'failed', 'canceled'].includes(t.status)
    )
    for (const t of targets) {
      this.resume(t.id)
    }
    return targets.length
  }

  /* ---------------- 调度 ---------------- */

  private async pump(): Promise<void> {
    if (this.running) return
    const next = [...this.tasks].reverse().find((t) => t.status === 'pending')
    if (!next) return
    this.running = true
    this.current = next
    this.pauseFlag = false
    this.abortController = new AbortController()
    next.status = 'running'
    next.updatedAt = Date.now()
    this.pushLog(next, 'info', '开始执行任务')
    this.startSpeedMeter(next)
    this.emitChange()
    try {
      await this.runTask(next)
      if (next.status === 'running') {
        next.status = 'completed'
        this.pushLog(next, 'success', '任务完成')
        const leftFailed = (next.failedItems || []).length
        if (leftFailed > 0) {
          this.pushLog(next, 'warn', `有 ${leftFailed} 个失败项，可在任务详情中「重试失败项」补下`)
        }
      }
    } catch (err) {
      const e = err as { message?: string }
      const curStatus: TaskStatus = next.status as TaskStatus
      if (this.pauseFlag || curStatus === 'paused') {
        /* 暂停或取消不算失败 */
      } else if (curStatus !== 'canceled') {
        next.status = 'failed'
        next.error = e?.message || '未知错误'
        this.pushLog(next, 'error', `任务失败：${next.error}`)
      }
    } finally {
      this.stopSpeedMeter(next)
      next.updatedAt = Date.now()
      this.running = false
      this.current = null
      this.abortController = null
      this.doSave()
      this.emitChange()
      void this.pump()
    }
  }

  /* ---------------- 执行 ---------------- */

  private async runTask(task: TaskInfo): Promise<void> {
    const settings = getSettings()
    // 每次运行会话重新累计「已完成用户数」（继续任务时不重复累计历史轮次）
    task.progress.usersDone = 0

    // live 模式：直播源解析 + HLS 分片流下载（独立流程，不复用用户媒体抓取）
    if (task.options.mode === 'live') {
      await this.runLiveTask(task, settings)
      return
    }

    const ctx: TaskRunContext = {
      task,
      settings,
      queue: new ConcurrencyQueue(settings.downloadConcurrency),
      pendingDownloads: [],
      seen: new Set<string>()
    }

    // 任务绑定的下载账号（空 = 跟随当前使用账号）
    const boundId = task.options.cookieAccountId || ''
    const boundCookie = boundId ? getAccountCookie(boundId) : ''
    if (boundId && boundCookie) {
      setCookieOverride(boundCookie)
      resetRateState()
      this.pushLog(task, 'info', `任务使用绑定账号执行：${this.accountLabel(boundId)}`)
    } else if (boundId) {
      this.pushLog(task, 'warn', '绑定的下载账号不可用（可能已被删除），已回退到当前使用账号')
    }

    try {
      for (let ui = 0; ui < task.usernames.length; ui++) {
        if (this.isInterrupted(task)) break
        await this.runOneUser(task, ctx, task.usernames[ui])
        if (this.isInterrupted(task)) break
      }

      // 收尾：等待所有下载完成
      await Promise.allSettled(ctx.pendingDownloads)

      if (this.isInterrupted(task) && task.status === 'running') {
        task.status = 'paused'
        this.pushLog(task, 'warn', '任务已暂停（进度已保存）')
      }
    } finally {
      // 任务结束：恢复全局账号
      if (getCookieOverride()) {
        setCookieOverride(null)
        resetRateState()
      }
    }
  }

  /** Live 直播模式：逐个解析直播源并下载 HLS 流（失败自动记录失败项，分片级续传） */
  private async runLiveTask(task: TaskInfo, settings: AppSettings): Promise<void> {
    for (const src of task.usernames) {
      if (this.isInterrupted(task)) break
      task.progress.currentUser = liveSourceLabel(src)
      task.updatedAt = Date.now()
      this.emitSoftChange()

      this.pushLog(task, 'info', `正在解析直播源：${liveSourceLabel(src)}`)
      let resolved: ResolvedLive
      try {
        resolved = await resolveLiveSource(src, {
          onLog: (level, msg) => this.pushLog(task, level, msg)
        })
      } catch (err) {
        if (this.isInterrupted(task)) break
        const msg = err instanceof Error ? err.message : String(err)
        this.markFailed(task, src, '', {
          kind: 'hls',
          qualityHeight: task.options.liveQualityHeight || 0
        })
        task.progress.usersDone++
        this.pushLog(task, 'error', `直播源解析失败：${msg}（可在任务详情中重试）`)
        this.emitSoftChange()
        continue
      }

      if (resolved.screenName) task.progress.currentUser = `@${resolved.screenName}`
      task.progress.mediaFound = 1
      this.pushLog(
        task,
        'success',
        `已解析直播流：${resolved.label}${resolved.title ? ` · ${resolved.title.slice(0, 60)}` : ''}`
      )
      this.emitSoftChange()

      const destPath = this.buildLiveDestPath(settings, resolved)
      const res = await this.downloadOne(task, src, destPath, settings.skipExisting, {
        qualityHeight: task.options.liveQualityHeight || 0,
        resolved
      })
      if (res === 'downloaded') {
        task.progress.downloaded++
      } else if (res === 'skipped') {
        task.progress.skipped++
        this.pushLog(task, 'info', '目标文件已存在，已跳过')
      } else if (res === 'failed') {
        this.markFailed(task, src, destPath, {
          kind: 'hls',
          qualityHeight: task.options.liveQualityHeight || 0
        })
        this.pushLog(task, 'warn', '已保留已完成的分片，可在任务详情中「重试失败项」续传补下')
      }
      task.progress.usersDone++
      task.updatedAt = Date.now()
      this.emitSoftChange()
      if (this.isInterrupted(task)) break
    }

    if (this.isInterrupted(task) && task.status === 'running') {
      task.status = 'paused'
      this.pushLog(task, 'warn', '任务已暂停（已下载分片已保留，继续任务时自动续传）')
    }
  }

  /** 根据直播源解析结果计算输出文件路径（直播命名变量：%POST_ID% 为直播 id、%EXT% 为 mp4） */
  private buildLiveDestPath(settings: AppSettings, resolved: ResolvedLive): string {
    return buildDestPath({
      downloadDir: settings.downloadDir,
      folderTemplate: settings.folderTemplate,
      fileNameTemplate: settings.fileNameTemplate,
      vars: {
        postId: resolved.id,
        postTime: resolved.startedAt > 0 ? new Date(resolved.startedAt) : null,
        userId: resolved.userId,
        userName: resolved.userName,
        userScreenName: resolved.screenName,
        mediaId: resolved.id,
        mediaWidth: 0,
        mediaHeight: 0,
        mediaIndex: 1,
        content: resolved.title,
        mediaType: 'live',
        ext: 'mp4',
        tags: []
      }
    })
  }

  /** 账号 id 的显示名（任务日志用） */
  private accountLabel(id: string): string {
    if (!id || id === 'primary') return `@${getSettings().cookieName || '主账号'}`
    const acc = (getSettings().cookiePool || []).find((a) => a.id === id)
    return acc ? `@${acc.name}` : id
  }

  /**
   * 锁推（受限）用户：依次用 Cookie 池中的账号探测 UserMedia 首页，
   * 返回第一个能访问该用户内容的账号 Cookie（探测失败的账号自动跳过）。
   */
  private async pickAccountForProtected(
    task: TaskInfo,
    user: ResolvedUser
  ): Promise<{ raw: string; name: string } | null> {
    const pool = (getSettings().cookiePool || []).filter((a) => !!a.encryptedCookie)
    if (pool.length === 0) return null
    this.pushLog(
      task,
      'warn',
      `@${user.screenName} 是受限（锁推）账号，尝试用 Cookie 池中的其他账号访问（候选 ${pool.length} 个）`
    )
    const prev = getCookieOverride()
    for (const account of pool) {
      if (this.isInterrupted(task)) return null
      const raw = getAccountCookie(account.id)
      if (!raw) continue
      setCookieOverride(raw)
      resetRateState()
      try {
        const page = await fetchUserMediaPage(
          user.id,
          null,
          {
            includeRetweets: task.options.includeRetweets,
            imageQuality: task.options.imageQuality,
            videoQuality: task.options.videoQuality
          },
          {
            onWait: (ms, reason) => this.pushLog(task, 'warn', reason),
            abortSignal: this.abortController?.signal
          }
        )
        if (page.scannedCount > 0) {
          this.pushLog(
            task,
            'success',
            `账号「${account.name}」可访问 @${user.screenName} 的受限内容，已切换该账号抓取`
          )
          return { raw, name: account.name }
        }
        this.pushLog(task, 'info', `账号「${account.name}」无法访问 @${user.screenName} 的受限内容（无可见推文）`)
      } catch (err) {
        if (this.isInterrupted(task)) return null
        const msg = err instanceof Error ? err.message : String(err)
        this.pushLog(task, 'warn', `账号「${account.name}」访问尝试失败：${msg}`)
      }
    }
    setCookieOverride(prev)
    resetRateState()
    this.pushLog(task, 'warn', `Cookie 池中没有能访问 @${user.screenName} 受限内容的账号，使用当前账号继续`)
    return null
  }

  /** 任务是否被暂停/取消 */
  private isInterrupted(task: TaskInfo): boolean {
    if (this.pauseFlag || task.status === 'paused' || task.status === 'canceled') return true
    return false
  }

  /**
   * 处理单个用户：解析 → 扫描（最新 / 日期分段）→ 等待其下载队列清空。
   * 解析失败会记录可重试的失败项（kind='user'），「重试失败项」复用本方法补跑。
   * @returns 是否正常完成（false = 解析失败或被中断，失败明细保留）
   */
  private async runOneUser(task: TaskInfo, ctx: TaskRunContext, username: string): Promise<boolean> {
    const settings = ctx.settings
    task.progress.currentUser = username
    this.emitSoftChange()

    let user: ResolvedUser
    // 本地缓存：同一用户名此前解析成功后直接复用，不重复调用解析接口
    const cacheKey = username.toLowerCase().replace(/^@+/, '')
    const userCache = (task.resolvedUsers = task.resolvedUsers || {})
    const cached = userCache[cacheKey]
    if (cached) {
      user = cached
      this.pushLog(task, 'info', `使用本地缓存的用户信息：@${user.screenName}（不重复调用解析接口）`)
    } else {
      try {
        user = await resolveUser(username, {
          onWait: (ms, reason) => this.pushLog(task, 'warn', reason),
          abortSignal: this.abortController?.signal
        })
        userCache[cacheKey] = { ...user }
        this.pushLog(task, 'info', `已解析用户 @${user.screenName}`)
      } catch (err) {
        if (this.isInterrupted(task)) return false
        const msg = err instanceof Error ? err.message : String(err)
        this.markFailed(task, `@${username}`, '', { kind: 'user' })
        this.pushLog(task, 'error', `@${username} 解析失败：${msg}（可在任务详情中重试）`)
        task.progress.usersDone++
        this.emitSoftChange()
        return false
      }
    }

    // 任务绑定的下载账号（空 = 跟随当前使用账号）
    const boundId = task.options.cookieAccountId || ''
    const boundCookie = boundId ? getAccountCookie(boundId) : ''

    // 锁推（受限）用户：未绑定账号且开关开启时，尝试用池中其他账号抓取
    let userSwitch: { raw: string; name: string } | null = null
    if (
      !boundId &&
      user.isProtected &&
      settings.autoSwitchAccount !== false &&
      (settings.cookiePool || []).length > 0
    ) {
      userSwitch = await this.pickAccountForProtected(task, user)
      if (userSwitch) {
        setCookieOverride(userSwitch.raw)
        resetRateState()
      }
    }

    try {
      if (task.options.mode === 'archive') {
        await this.runArchiveUser(ctx, user)
      } else {
        await this.runLatestUser(ctx, user)
      }
    } finally {
      if (userSwitch) {
        // 恢复任务级账号（绑定账号或当前使用账号）
        setCookieOverride(boundCookie || null)
        resetRateState()
      }
    }

    // 等待该用户的下载队列清空后再继续下一个用户
    await Promise.allSettled(ctx.pendingDownloads)
    ctx.pendingDownloads.length = 0
    task.progress.usersDone++
    this.emitSoftChange()
    return !this.isInterrupted(task)
  }

  /**
   * 最新媒体模式：直接抓取用户媒体时间线（UserMedia 分页），尽可能向更旧方向翻页抓全。
   * 本地续扫（避免重复接口调用）：
   * - 上次未扫完（保存有翻页断点）：从断点继续向更旧翻页，不重抓已处理区域；
   * - 已扫到底：从最新扫描到本地边界（已处理的最旧推文 id）即停，只拉新内容。
   */
  private async runLatestUser(ctx: TaskRunContext, user: ResolvedUser): Promise<void> {
    const task = ctx.task
    const opts = task.options
    const resume = task.latestResume
    let useBoundary = !resume?.cursor
    const boundaryId = resume?.oldestId || ''
    let cursor: string | null = resume?.cursor || null
    let userScanned = 0
    let page = 0
    let mediaPages = 0
    let roundOldestId = ''
    let retriedFromTop = false
    let reachedBoundary = false
    let nextCursor: string | null = cursor
    let emptyStreak = 0

    if (cursor) {
      this.pushLog(task, 'info', `从上次翻页断点继续扫描 @${user.screenName}（已处理区域不重复抓取）`)
    } else if (boundaryId) {
      this.pushLog(task, 'info', `扫描 @${user.screenName} 的新内容（遇到本地已处理边界即停）`)
    }

    for (;;) {
      if (this.isInterrupted(task)) break
      page++
      let result
      try {
        result = await fetchUserMediaPage(
          user.id,
          cursor,
          {
            includeRetweets: opts.includeRetweets,
            imageQuality: opts.imageQuality,
            videoQuality: opts.videoQuality
          },
          {
            onWait: (ms, reason) => this.pushLog(task, 'warn', reason),
            abortSignal: this.abortController?.signal
          }
        )
      } catch (err) {
        if (this.isInterrupted(task)) break
        if (err instanceof XApiError && err.isAuthError) throw err
        const msg = err instanceof Error ? err.message : String(err)
        // 断点游标可能已失效（服务端报错）：清除断点后从最新重试一次
        if (cursor && !retriedFromTop) {
          retriedFromTop = true
          cursor = null
          useBoundary = true
          this.pushLog(task, 'warn', `翻页断点已失效（${msg}），改为从最新重新扫描（已处理内容由本地去重跳过）`)
          continue
        }
        this.pushLog(task, 'error', `@${user.screenName} 第 ${page} 页抓取失败：${msg}`)
        break
      }

      userScanned += result.scannedCount
      mediaPages++
      task.progress.scannedTweets += result.scannedCount
      task.progress.mediaFound += result.tweets.reduce((n, t) => n + t.media.length, 0)
      this.emitSoftChange()

      reachedBoundary = false
      for (const tweet of result.tweets) {
        const id = tweet.tweetId || ''
        // 从最新开始扫时：遇到本地已处理边界即停（更旧的推文此前已处理）
        if (useBoundary && boundaryId && id && tweetIdLE(id, boundaryId)) {
          reachedBoundary = true
          break
        }
        if (id && (!roundOldestId || tweetIdLE(id, roundOldestId))) roundOldestId = id
        this.scheduleTweetDownloads(ctx, tweet, user)
      }

      // 本地续扫状态：记录下次继续的断点（到达边界 / 扫到底时为 null）
      nextCursor = reachedBoundary || !result.nextCursor ? null : result.nextCursor
      task.latestResume = {
        cursor: nextCursor,
        oldestId: roundOldestId || boundaryId
      }
      task.updatedAt = Date.now()
      this.scheduleSave()

      if (reachedBoundary) {
        this.pushLog(task, 'info', `@${user.screenName} 已到达本地已处理边界，新内容扫描完成`)
        break
      }
      if (this.isInterrupted(task)) break
      if (!nextCursor) break
      cursor = nextCursor
      if (opts.maxTweetsPerUser > 0 && userScanned >= opts.maxTweetsPerUser) {
        this.pushLog(task, 'info', `@${user.screenName} 已达到扫描上限（${opts.maxTweetsPerUser} 条推文）`)
        break
      }
      if (result.scannedCount === 0) {
        // X 除返回空 cursor 外，也可能以「空页」标记时间线结束：连续多页无内容才判定到底，
        // 单页空可能为服务端暂时性抖动，继续翻页避免过早停止导致漏抓
        emptyStreak++
        if (emptyStreak >= MAX_LATEST_EMPTY_PAGES) {
          this.pushLog(task, 'info', `@${user.screenName} 连续 ${emptyStreak} 页无内容，判定媒体时间线已扫描到底`)
          task.latestResume = {
            cursor: null,
            oldestId: roundOldestId || boundaryId
          }
          task.updatedAt = Date.now()
          this.scheduleSave()
          nextCursor = null
          break
        }
        this.pushLog(task, 'warn', `@${user.screenName} 第 ${page} 页无返回内容（连续 ${emptyStreak} 页），继续翻页`)
      } else {
        emptyStreak = 0
      }
    }

    if (mediaPages > 0) {
      this.pushLog(task, 'info', `@${user.screenName} 本轮接口调用统计：媒体时间线翻页 ${mediaPages} 页`)
    }
  }

  /**
   * 日期分段模式：高级搜索从注册时间（或指定开始日期）逐段抓取到结束日期，
   * 突破 UserMedia 时间线只能回溯约最近两千条推文的限制；
   * 单个分段结果超出搜索窗口时自动二分补抓。
   */
  private async runArchiveUser(ctx: TaskRunContext, user: ResolvedUser): Promise<void> {
    const task = ctx.task
    const opts = task.options

    // 1. 确定日期范围（开始日期：手动指定 > 注册时间 > 兜底）
    let startMs = opts.startDate ? parseDateStr(opts.startDate) : null
    if (startMs === null && user.createdAt) startMs = tweetTimeMs(user.createdAt)
    if (startMs === null) {
      startMs = parseDateStr(FALLBACK_START_DATE) as number
      this.pushLog(
        task,
        'warn',
        `未能获取 @${user.screenName} 的注册时间，使用 ${FALLBACK_START_DATE} 作为开始日期`
      )
    } else if (!opts.startDate && user.createdAt) {
      this.pushLog(task, 'info', `已获取 @${user.screenName} 的注册时间：${toDateStr(startMs)}（作为开始日期）`)
    }
    let endMs = opts.endDate ? parseDateStr(opts.endDate) : null
    if (endMs === null) endMs = Date.now()
    if (!(startMs < endMs)) {
      this.pushLog(task, 'warn', `日期范围无效（${toDateStr(startMs)} ~ ${toDateStr(endMs)}），已跳过`)
      return
    }

    // 2. 分段抓取（按日期分段与二分拆分的实现见 runArchiveRange）
    await this.runArchiveRange(ctx, user, startMs, endMs, '日期分段下载')
  }

  /**
   * 按日期分段抓取 [startMs, endMs) 区间（archive 模式核心实现）：
   * 分段步进取任务选项 segmentStep（默认按月）；本地查重跳过此前已完成分段
   * （archiveDoneUntil，不重复调用接口）；段内被搜索窗口截断时自动二分补抓。
   */
  private async runArchiveRange(
    ctx: TaskRunContext,
    user: ResolvedUser,
    startMs: number,
    endMs: number,
    label: string
  ): Promise<void> {
    const task = ctx.task
    const opts = task.options
    task.progress.effectiveStart = toDateStr(startMs)

    // 1. 按步进粒度生成初始分段（1 天 / 7 天 / 1 月）
    const segStep = opts.segmentStep || 'month'
    const allSegs = buildSegments(startMs, endMs, segStep)
    if (allSegs.length === 0) {
      this.pushLog(task, 'warn', '日期范围内没有可抓取的分段')
      return
    }
    // 2. 本地查重：跳过此前已完整扫描的历史分段（仅保留覆盖今天及以后的活跃分段拉新），不重复调用接口
    const todayStr = toDateStr(Date.now())
    const doneUntil = task.archiveDoneUntil || ''
    const isSegDone = (seg: DateSegment): boolean =>
      !!doneUntil && seg.until <= doneUntil && seg.until < todayStr
    const skippedCount = allSegs.filter(isSegDone).length
    const pendingSegs = allSegs.filter((seg) => !isSegDone(seg))
    if (skippedCount > 0) {
      this.pushLog(
        task,
        'info',
        `已跳过 ${skippedCount} 个此前完成的历史分段（截至 ${doneUntil}，本地查重不重复抓取）`
      )
    }
    task.progress.segmentsTotal = skippedCount + pendingSegs.length
    task.progress.segmentsDone = skippedCount
    this.pushLog(
      task,
      'info',
      `${label}：${toDateStr(startMs)} ~ ${toDateStr(endMs)}，步进 ${SEGMENT_STEP_LABELS[segStep]}，本次待抓取 ${pendingSegs.length} 个分段`
    )
    this.emitSoftChange()

    let userScanned = 0
    let limitReached = false

    // 3. 逐段抓取
    while (pendingSegs.length > 0) {
      if (this.isInterrupted(task)) break
      const seg = pendingSegs.shift() as DateSegment
      const query = buildSegmentQuery(user.screenName, seg)
      task.progress.currentRange = `${seg.since} ~ ${seg.until}`
      this.pushLog(
        task,
        'info',
        `抓取分段 ${seg.since} ~ ${seg.until}（已完成 ${task.progress.segmentsDone}/${task.progress.segmentsTotal}）`
      )
      this.emitSoftChange()

      const sinceMs = parseDateStr(seg.since) as number
      let cursor: string | null = null
      let page = 0
      let lastMs = 0
      let segFailed = false

      for (;;) {
        if (this.isInterrupted(task)) break
        page++
        let result
        try {
          result = await fetchSearchPage(
            query,
            cursor,
            {
              includeRetweets: opts.includeRetweets,
              imageQuality: opts.imageQuality,
              videoQuality: opts.videoQuality
            },
            {
              onWait: (ms, reason) => this.pushLog(task, 'warn', reason),
              abortSignal: this.abortController?.signal
            }
          )
        } catch (err) {
          if (this.isInterrupted(task)) break
          if (err instanceof XApiError && err.isAuthError) throw err
          const msg = err instanceof Error ? err.message : String(err)
          this.pushLog(task, 'error', `分段 ${seg.since} ~ ${seg.until} 第 ${page} 页抓取失败：${msg}`)
          segFailed = true
          break
        }

        userScanned += result.scannedCount
        task.progress.scannedTweets += result.scannedCount

        for (const tweet of result.tweets) {
          const tMs = tweetTimeMs(tweet.createdAt)
          if (tMs > 0 && (lastMs === 0 || tMs < lastMs)) lastMs = tMs
          if (tMs > 0 && tMs < sinceMs) continue // 越界（早于本段起点）防御性跳过
          task.progress.mediaFound += tweet.media.length
          this.scheduleTweetDownloads(ctx, tweet, user)
        }
        this.emitSoftChange()

        cursor = result.nextCursor
        if (!cursor) break
        if (opts.maxTweetsPerUser > 0 && userScanned >= opts.maxTweetsPerUser) {
          this.pushLog(task, 'info', `已达到扫描上限（${opts.maxTweetsPerUser} 条推文），提前结束`)
          limitReached = true
          break
        }
        if (result.scannedCount === 0) break
      }

      // 4. 段结束：未抓到底（搜索窗口截断）则二分补抓
      if (!segFailed && !limitReached && lastMs > 0 && shouldSplitSegment(seg, lastMs, MAX_SPLIT_DEPTH)) {
        const [a, b] = splitSegment(seg, lastMs)
        this.pushLog(
          task,
          'warn',
          `分段 ${seg.since} ~ ${seg.until} 未抓到底（搜索窗口截断），自动拆分为 ${a.since} ~ ${a.until} 与 ${b.since} ~ ${b.until} 继续补抓`
        )
        pendingSegs.unshift(a, b)
        task.progress.segmentsTotal += 2
      } else {
        task.progress.segmentsDone++
        // 记录已完整扫描到的日期上界（继续任务时跳过更早的分段，本地查重不重复抓取）
        if (!task.archiveDoneUntil || seg.until > task.archiveDoneUntil) {
          task.archiveDoneUntil = seg.until
        }
      }
      this.emitSoftChange()
      if (limitReached) break
    }
    task.progress.currentRange = ''
    this.emitSoftChange()
  }

  /** 调度一条推文的全部媒体下载（两种模式共用；含任务内去重与命名渲染；作者信息缺失时以任务目标用户兜底） */
  private scheduleTweetDownloads(ctx: TaskRunContext, tweet: ParsedTweet, user: ResolvedUser): void {
    const { task } = ctx
    const dedupKey = `${tweet.tweetId}:${tweet.media.length}:${tweet.media[0]?.url || ''}`
    if (ctx.seen.has(dedupKey)) return
    ctx.seen.add(dedupKey)

    const postTime = tweet.createdAt ? new Date(tweet.createdAt) : null
    const validTime = postTime && !isNaN(postTime.getTime()) ? postTime : null

    for (let mi = 0; mi < tweet.media.length; mi++) {
      const m = tweet.media[mi]
      const destPath = buildDestPath({
        downloadDir: ctx.settings.downloadDir,
        folderTemplate: ctx.settings.folderTemplate,
        fileNameTemplate: ctx.settings.fileNameTemplate,
        vars: {
          postId: tweet.tweetId,
          postTime: validTime,
          userId: tweet.authorId || user.id,
          userName: tweet.authorName || user.name,
          userScreenName: tweet.authorScreenName || user.screenName,
          mediaId: m.mediaId,
          mediaWidth: m.width,
          mediaHeight: m.height,
          mediaIndex: mi + 1,
          content: tweet.fullText,
          mediaType: m.kind,
          ext: m.ext,
          tags: tweet.tags
        }
      })
      const dlPromise = ctx.queue
        .run(() => this.downloadOne(task, m.url, destPath, ctx.settings.skipExisting))
        .then((res: 'downloaded' | 'skipped' | 'failed' | 'interrupted') => {
          if (res === 'downloaded') task.progress.downloaded++
          else if (res === 'skipped') task.progress.skipped++
          else if (res === 'failed') this.markFailed(task, m.url, destPath)
          task.updatedAt = Date.now()
          this.emitSoftChange()
        })
      ctx.pendingDownloads.push(dlPromise)
    }
  }

  private async downloadOne(
    task: TaskInfo,
    url: string,
    destPath: string,
    skipExisting: boolean,
    hls?: { qualityHeight: number; resolved?: ResolvedLive }
  ): Promise<'downloaded' | 'skipped' | 'failed' | 'interrupted'> {
    // 暂停 / 取消时退出的排队项不属于失败（不计入失败统计）
    if (this.pauseFlag || task.status === 'canceled') return 'interrupted'
    const settings = getSettings()
    let res: DownloadResult
    let label = destPath.split(/[\\/]/).pop() || url
    if (hls) {
      // 直播 / HLS 流：解析直播源（重试时重新解析以获取新鲜令牌）后分片下载
      label = liveSourceLabel(url)
      try {
        const resolved =
          hls.resolved ||
          (await resolveLiveSource(url, {
            onLog: (level, msg) => this.pushLog(task, level, msg)
          }))
        label = resolved.label
        const dest = destPath || this.buildLiveDestPath(settings, resolved)
        res = await downloadHls({
          playlistUrl: resolved.playlistUrl,
          destPath: dest,
          skipExisting,
          qualityHeight: hls.qualityHeight || 0,
          maxRetries: Math.max(1, settings.maxRetries ?? 10),
          abortSignal: this.abortController?.signal,
          isInterrupted: () => this.isInterrupted(task),
          onProgress: (delta) => {
            task.progress.bytesDownloaded += delta
          },
          onLog: (level, msg) => this.pushLog(task, level, msg)
        })
      } catch (err) {
        res = { status: 'failed', error: err instanceof Error ? err.message : String(err) }
      }
    } else {
      res = await downloadFile(
        {
          url,
          destPath,
          skipExisting,
          referer: 'https://x.com/',
          abortSignal: this.abortController?.signal,
          onProgress: (delta) => {
            task.progress.bytesDownloaded += delta
          }
        },
        Math.max(1, settings.maxRetries ?? 10)
      )
    }
    if (res.status === 'failed') {
      // 暂停 / 取消导致的中断不计入失败
      if (this.pauseFlag || (task.status as TaskStatus) === 'canceled') return 'interrupted'
      this.pushLog(task, 'error', `下载失败：${label}（${res.error}）`)
      return 'failed'
    }
    return res.status
  }

  /**
   * 标记一项失败（去重）并同步失败计数：失败数始终等于失败明细数，
   * 同一项跨轮次重复失败不会重复计数（供「重试失败项」使用）。
   */
  private markFailed(
    task: TaskInfo,
    url: string,
    destPath: string,
    opts?: { kind?: 'file' | 'hls' | 'user'; qualityHeight?: number }
  ): void {
    const list = (task.failedItems = task.failedItems || [])
    if (!list.some((it) => it.url === url && it.destPath === destPath)) {
      list.push({ url, destPath, ...(opts || {}) })
    }
    task.progress.failed = list.length
  }

  /** 从失败明细中移除一项并同步失败计数（补下成功后调用） */
  private clearFailedItem(task: TaskInfo, item: FailedMediaItem): void {
    task.failedItems = (task.failedItems || []).filter((it) => it !== item)
    task.progress.failed = (task.failedItems || []).length
  }

  /**
   * 重试任务中下载失败的媒体项（仅重下失败项，已成功/已跳过的项不重复处理）。
   * 重试期间任务临时显示为运行中，结束后恢复原状态并同步失败计数。
   */
  async retryFailed(id: string): Promise<{ ok: boolean; message?: string; total?: number }> {
    const task = this.tasks.find((x) => x.id === id)
    if (!task) return { ok: false, message: '任务不存在' }
    if (task.status === 'running' || task.status === 'pending') {
      return { ok: false, message: '任务正在运行，请先暂停或等待其结束后再重试' }
    }
    if (this.running) return { ok: false, message: '当前有其他任务正在运行，请等待其结束后再重试' }
    const items: FailedMediaItem[] = task.failedItems || []
    if (items.length === 0) return { ok: false, message: '该任务没有可重试的失败项' }

    const settings = getSettings()
    const restored: TaskStatus = task.status
    this.running = true
    this.current = task
    this.pauseFlag = false
    this.abortController = new AbortController()
    task.status = 'running'
    task.updatedAt = Date.now()
    this.pushLog(task, 'info', `开始重试 ${items.length} 个失败项`)
    this.startSpeedMeter(task)
    this.emitChange()

    // 与 runTask 一致：任务绑定账号时使用绑定账号
    const boundId = task.options.cookieAccountId || ''
    const boundCookie = boundId ? getAccountCookie(boundId) : ''
    if (boundId && boundCookie) {
      setCookieOverride(boundCookie)
      resetRateState()
      this.pushLog(task, 'info', `重试使用绑定账号执行：${this.accountLabel(boundId)}`)
    } else if (boundId) {
      this.pushLog(task, 'warn', '绑定的下载账号不可用（可能已被删除），已回退到当前使用账号')
    }

    try {
      const queue = new ConcurrencyQueue(settings.downloadConcurrency)
      const jobs = items.map((item) =>
        queue.run(async () => {
          if (this.pauseFlag || task.status === 'canceled') return
          if (item.kind === 'user') {
            // 用户名解析失败：重新解析并重扫该用户全部媒体
            const username = item.url.replace(/^@/, '')
            const uctx: TaskRunContext = {
              task,
              settings,
              queue: new ConcurrencyQueue(settings.downloadConcurrency),
              pendingDownloads: [],
              seen: new Set<string>()
            }
            const ok = await this.runOneUser(task, uctx, username)
            if (ok) this.clearFailedItem(task, item)
            task.updatedAt = Date.now()
            this.emitSoftChange()
            return
          }
          const res = await this.downloadOne(
            task,
            item.url,
            item.destPath,
            settings.skipExisting,
            item.kind === 'hls' ? { qualityHeight: item.qualityHeight || 0 } : undefined
          )
          if (res === 'downloaded' || res === 'skipped') {
            if (res === 'downloaded') task.progress.downloaded++
            else task.progress.skipped++
            this.clearFailedItem(task, item)
          }
          task.updatedAt = Date.now()
          this.emitSoftChange()
        })
      )
      await Promise.allSettled(jobs)

      const left = (task.failedItems || []).length
      const recovered = items.length - left
      task.progress.failed = left
      this.pushLog(
        task,
        left === 0 ? 'success' : 'warn',
        left === 0
          ? `失败项重试完成：补下 ${recovered}/${items.length} 个，失败项已清空`
          : `失败项重试结束：补下 ${recovered} 个，仍有 ${left} 个失败（可稍后再次重试）`
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.pushLog(task, 'error', `重试失败项时出错：${msg}`)
    } finally {
      this.stopSpeedMeter(task)
      if (task.status === 'running') task.status = restored
      task.updatedAt = Date.now()
      this.running = false
      this.current = null
      this.abortController = null
      if (getCookieOverride()) setCookieOverride(null)
      this.doSave()
      this.emitChange()
      void this.pump()
    }
    return { ok: true, total: items.length }
  }

  /* ---------------- 速度计量 ---------------- */

  /** 启动下载速度计量（8 秒滑动窗口，每秒刷新，写入 progress.speedBps） */
  private startSpeedMeter(task: TaskInfo): void {
    this.stopSpeedMeter()
    this.speedSamples = [{ t: Date.now(), b: task.progress.bytesDownloaded }]
    this.speedTimer = setInterval(() => {
      if (!this.current || this.current.id !== task.id) return
      const now = Date.now()
      this.speedSamples.push({ t: now, b: task.progress.bytesDownloaded })
      while (this.speedSamples.length > 2 && now - this.speedSamples[0].t > 8000) {
        this.speedSamples.shift()
      }
      const first = this.speedSamples[0]
      const dt = (now - first.t) / 1000
      task.progress.speedBps =
        dt > 0.5 ? Math.max(0, Math.round((task.progress.bytesDownloaded - first.b) / dt)) : 0
      this.emitSoftChange()
    }, 1000)
  }

  /** 停止速度计量（任务结束时调用） */
  private stopSpeedMeter(task?: TaskInfo): void {
    if (this.speedTimer) {
      clearInterval(this.speedTimer)
      this.speedTimer = null
    }
    this.speedSamples = []
    if (task) task.progress.speedBps = 0
  }

  /* ---------------- 日志与事件 ---------------- */

  private pushLog(task: TaskInfo, level: TaskLogItem['level'], msg: string): void {
    task.logs.push({ t: Date.now(), level, msg })
    if (task.logs.length > 300) task.logs.splice(0, task.logs.length - 300)
    task.updatedAt = Date.now()
    this.emitChange()
  }

  private emitTimer: NodeJS.Timeout | null = null
  private emitSoftChange(): void {
    if (this.emitTimer) return
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null
      this.emitChange()
    }, 400)
  }

  private emitChange(): void {
    this.emit('change', this.list())
    this.scheduleSave()
  }

  /** 是否有任务在运行 */
  isBusy(): boolean {
    return this.running
  }

  async stopAll(): Promise<void> {
    if (this.current) {
      this.pauseFlag = true
      this.abortController?.abort()
      await sleep(50)
    }
  }
}

/** 清洗用户输入的用户名（支持 @name、x.com/name 链接） */
export function normalizeUsername(input: string): string | null {
  let s = (input || '').trim()
  if (!s) return null
  // 从 URL 中提取
  const urlMatch = s.match(/(?:twitter\.com|x\.com)\/([A-Za-z0-9_]{1,15})/i)
  if (urlMatch) s = urlMatch[1]
  s = s.replace(/^@+/, '')
  // 去掉查询串等残留
  s = s.split(/[\s,/?#]/)[0]
  if (!/^[A-Za-z0-9_]{1,15}$/.test(s)) return null
  return s
}

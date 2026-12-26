/**
 * 关注列表导出编排：
 * 解析目标账号 → 受限（锁推）目标探测可用账号 → Following 时间线翻页抓取 → 写入 TXT / XLSX。
 * 复用项目的限速退避（xClient）、Cookie 池（settings）与错误归类（XApiError）；
 * 抓取期间通过 hooks 向 IPC 层推送进度与日志。
 */
import { promises as fsp } from 'fs'
import { FollowingExportFormat, FollowingExportProgress, FollowingExportResult } from '../../shared/types'
import { getAccountCookie, getCookieOverride, getSettings, setCookieOverride } from './settings'
import { resetRateState } from './xClient'
import { FetchFollowingPageResult, FollowingUser, fetchFollowingPage } from './following'
import { ResolvedUser, resolveUser } from './userMedia'
import { XlsxColumn, buildXlsx } from './xlsx'

export type FollowingLogLevel = 'info' | 'warn' | 'error' | 'success'

export interface FollowingExportHooks {
  /** 解析完成后由调用方决定保存路径（弹保存对话框；返回 null 表示用户取消） */
  chooseDestPath: (canonicalScreenName: string) => Promise<string | null>
  onProgress?: (p: FollowingExportProgress) => void
  onLog?: (level: FollowingLogLevel, message: string) => void
}

/** 连续空页达到该数量即停止翻页（与社区实现一致：cursor 仍在但页面为空可能只是被过滤） */
const MAX_EMPTY_PAGES = 3

const TYPE_PROTECTED = '锁推（受保护）'
const TYPE_OPEN = '开放（公开）'

const XLSX_COLUMNS: XlsxColumn[] = [
  { title: '用户名', width: 22 },
  { title: '昵称', width: 26 },
  { title: '账号类型', width: 18 },
  { title: '简介', width: 60 },
  { title: '粉丝数', width: 12 },
  { title: '关注数', width: 12 },
  { title: '注册时间', width: 24 },
  { title: '用户ID', width: 20 }
]

/** X 原始时间（Wed Dec 24 20:25:22 +0000 2008）→ 2008-12-24 20:25:22（解析失败时原样返回） */
function formatCreatedAt(raw?: string): string {
  if (!raw) return ''
  const d = new Date(raw)
  if (Number.isNaN(d.getTime())) return raw
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(
    d.getUTCMinutes()
  )}:${p(d.getUTCSeconds())}`
}

/**
 * TXT 内容：按账号类型分组输出（先「-------锁推-------」后「-------公开-------」，
 * 标题下每行一个 @用户名；空分组省略标题）。UTF-8 BOM，\r\n 换行。
 * 标题行不含注释语义、也不匹配用户名字符集，可被「新建任务」直接再次导入并被安全忽略。
 */
export function buildTxtContent(users: FollowingUser[]): string {
  const protectedUsers = users.filter((u) => u.isProtected)
  const openUsers = users.filter((u) => !u.isProtected)
  const lines: string[] = []
  if (protectedUsers.length > 0) {
    lines.push('-------锁推-------')
    for (const u of protectedUsers) lines.push(`@${u.screenName}`)
  }
  if (openUsers.length > 0) {
    lines.push('-------公开-------')
    for (const u of openUsers) lines.push(`@${u.screenName}`)
  }
  if (lines.length === 0) return '\uFEFF'
  return '\uFEFF' + lines.join('\r\n') + '\r\n'
}

function buildXlsxContent(users: FollowingUser[]): Buffer {
  const rows = users.map((u) => [
    `@${u.screenName}`,
    u.name,
    u.isProtected ? TYPE_PROTECTED : TYPE_OPEN,
    u.bio,
    u.followersCount ?? '',
    u.followingCount ?? '',
    formatCreatedAt(u.createdAt),
    u.id
  ])
  return buildXlsx(XLSX_COLUMNS, rows, '关注列表')
}

export class FollowingExporter {
  private controller: AbortController | null = null

  /** 是否有导出正在进行 */
  get running(): boolean {
    return !!this.controller
  }

  cancel(): void {
    this.controller?.abort()
  }

  /**
   * 执行一次导出（返回结果对象，不抛异常；用户取消时 canceled=true）。
   * @param screenName 目标账号用户名（不含 @）
   * @param format 导出格式（txt / xlsx）
   * @param hooks 保存路径选择与进度/日志回调（由 IPC 层提供）
   */
  async export(
    screenName: string,
    format: FollowingExportFormat,
    hooks: FollowingExportHooks
  ): Promise<FollowingExportResult> {
    if (this.controller) return { ok: false, message: '已有导出任务正在进行中，请等待其完成或先取消' }
    const controller = new AbortController()
    this.controller = controller
    const signal = controller.signal
    const log = (level: FollowingLogLevel, message: string): void => hooks.onLog?.(level, message)
    const progress = (
      phase: FollowingExportProgress['phase'],
      pages: number,
      count: number,
      message: string
    ): void => hooks.onProgress?.({ phase, pages, count, message })

    // 抓取期间可能切换 Cookie 覆盖（锁推探测），结束时恢复原值，避免影响正在运行的任务
    const prevOverride = getCookieOverride()
    try {
      log('info', `开始导出 @${screenName} 的关注列表（格式：${format === 'xlsx' ? 'XLSX' : 'TXT'}）`)
      progress('resolve', 0, 0, `正在解析账号 @${screenName} ...`)
      const user = await resolveUser(screenName, {
        onWait: (_ms, reason) => log('info', reason),
        abortSignal: signal
      })
      log('info', `已解析 @${user.screenName}（${user.name}）${user.isProtected ? '，该账号为受限（锁推）账号' : ''}`)

      // 保存路径（弹保存对话框；用户取消时不发起抓取）
      const destPath = await hooks.chooseDestPath(user.screenName)
      if (!destPath) {
        log('info', '用户取消了保存')
        return { ok: false, canceled: true, message: '已取消导出（未选择保存位置）' }
      }

      // 受限（锁推）账号：其关注列表仅对已获批准的关注者可见，需探测 Cookie 池
      let firstPage: FetchFollowingPageResult | null = null
      if (user.isProtected) {
        progress('probe', 0, 0, '受限账号：正在探测可查看其关注列表的账号 ...')
        const picked = await this.probeAccount(user, log, signal)
        if (picked) {
          setCookieOverride(picked.raw)
          resetRateState()
          firstPage = picked.page
        }
      }

      // 翻页抓取（空页连续 MAX_EMPTY_PAGES 次或游标停滞时停止）
      progress('fetching', 0, 0, '正在抓取关注列表 ...')
      const all: FollowingUser[] = []
      const seen = new Set<string>()
      let cursor: string | null = null
      let pages = 0
      let emptyPages = 0
      for (;;) {
        if (signal.aborted) {
          log('warn', '导出已取消')
          return { ok: false, canceled: true, message: '已取消导出（未写入文件）' }
        }
        const page: FetchFollowingPageResult = firstPage
          ? firstPage
          : await fetchFollowingPage(user.id, cursor, {
              onWait: (_ms, reason) => log('info', reason),
              abortSignal: signal
            })
        firstPage = null
        pages++
        for (const u of page.users) {
          if (!seen.has(u.id)) {
            seen.add(u.id)
            all.push(u)
          }
        }
        progress('fetching', pages, all.length, `已抓取 ${all.length} 个账号（第 ${pages} 页）`)
        if (!page.nextCursor) break
        if (page.users.length === 0) {
          emptyPages++
          if (emptyPages >= MAX_EMPTY_PAGES) break
        } else {
          emptyPages = 0
        }
        if (page.nextCursor === cursor) break // 游标停滞，防止死循环
        cursor = page.nextCursor
      }

      const protectedCount = all.filter((u) => u.isProtected).length
      progress('writing', pages, all.length, `正在写入 ${format === 'xlsx' ? 'XLSX' : 'TXT'} 文件 ...`)
      if (format === 'xlsx') {
        await fsp.writeFile(destPath, buildXlsxContent(all))
      } else {
        await fsp.writeFile(destPath, buildTxtContent(all), 'utf-8')
      }
      log('success', `导出完成：共 ${all.length} 个账号（其中受限 ${protectedCount} 个）`)
      progress('writing', pages, all.length, `导出完成：共 ${all.length} 个账号`)
      return { ok: true, path: destPath, total: all.length, protectedCount }
    } catch (err) {
      if (signal.aborted) {
        log('warn', '导出已取消')
        return { ok: false, canceled: true, message: '已取消导出' }
      }
      const msg = err instanceof Error ? err.message : String(err)
      log('error', `导出失败：${msg}`)
      return { ok: false, message: msg }
    } finally {
      this.controller = null
      setCookieOverride(prevOverride)
      resetRateState()
    }
  }

  /**
   * 受限（锁推）目标探测：依次尝试当前账号与 Cookie 池账号，
   * 返回第一个能获取到关注列表内容的账号（探测请求直接复用为第一页，不重复请求）。
   * 所有候选都拿不到内容但存在「可请求但为空」的结果时返回该空结果（列表可能确实为空）；
   * 全部请求均失败时抛出最后一次错误。
   */
  private async probeAccount(
    user: ResolvedUser,
    log: (level: FollowingLogLevel, message: string) => void,
    signal: AbortSignal
  ): Promise<{ raw: string | null; label: string; page: FetchFollowingPageResult } | null> {
    const pool = (getSettings().cookiePool || []).filter((a) => !!a.encryptedCookie)
    const candidates: Array<{ raw: string | null; label: string }> = [
      { raw: null, label: '当前账号' },
      ...pool.map((a) => ({ raw: getAccountCookie(a.id), label: a.name }))
    ]
    log('info', `@${user.screenName} 是受限（锁推）账号，尝试用 ${candidates.length} 个候选账号探测其关注列表可见性`)
    let emptyFallback: { raw: string | null; label: string; page: FetchFollowingPageResult } | null = null
    let lastError: unknown = null
    for (const cand of candidates) {
      if (signal.aborted) return emptyFallback
      if (cand.raw !== null && !cand.raw) continue
      setCookieOverride(cand.raw)
      resetRateState()
      try {
        const page = await fetchFollowingPage(user.id, null, {
          onWait: (_ms, reason) => log('info', reason),
          abortSignal: signal
        })
        if (page.users.length > 0) {
          log('success', `账号「${cand.label}」可查看 @${user.screenName} 的关注列表，已使用该账号抓取`)
          return { ...cand, page }
        }
        log('warn', `账号「${cand.label}」未能获取到 @${user.screenName} 的关注列表内容`)
        if (!emptyFallback) emptyFallback = { ...cand, page }
      } catch (err) {
        if (signal.aborted) return emptyFallback
        lastError = err
        log('warn', `账号「${cand.label}」访问失败：${err instanceof Error ? err.message : String(err)}`)
      }
    }
    if (emptyFallback) {
      log('warn', '所有候选账号均未返回关注列表内容，结果可能为空（目标未关注任何账号，或没有账号获准查看）')
      return emptyFallback
    }
    if (lastError) throw lastError
    return null
  }
}

/** 全局单例（IPC 层用于启动/取消导出） */
export const followingExporter = new FollowingExporter()

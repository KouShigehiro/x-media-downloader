/**
 * X 直播源解析：将用户输入的直播链接 / 推文链接 / m3u8 直链
 * 解析为可下载的 HLS 播放列表地址与主播信息。
 *
 * 解析路径：
 * - x.com/i/broadcasts/{id} -> X 现役公开接口（broadcasts/show.json + live_video_stream，直播中与回放通用；旧 Periscope 接口兜底）
 * - x.com/{用户}/status/{id} -> 推文数据公开接口（提取内嵌 m3u8）
 * - .m3u8 直链 -> 直接使用
 */
import { cleanLiveSources, isLiveSource, liveSourceLabel, normalizeUserHandle } from '../../shared/live'
import { getHttpClient } from './xClient'
import { resolveUser } from './userMedia'
import { fetchRawSearchPage } from './search'

export { cleanLiveSources, isLiveSource, liveSourceLabel }

type AnyRec = Record<string, unknown>

export interface ResolvedLive {
  /** 源标识（broadcast id / 推文 id / m3u8 主机名），用于命名模板 %POST_ID% */
  id: string
  /** 展示标签（含主播名与直播状态） */
  label: string
  /** 主播 screen name（可能为空） */
  screenName: string
  /** 主播昵称（可能为空） */
  userName: string
  /** 主播数字 id（可能为空） */
  userId: string
  /** 标题（用于命名模板 %CONTENT%） */
  title: string
  /** 开始时间（毫秒，0 = 未知） */
  startedAt: number
  /** 可下载的媒体播放列表地址 */
  playlistUrl: string
  /** true = 直播中；false = 回放；undefined = 未知 */
  isLive?: boolean
}

export interface ResolveLiveHooks {
  onLog?: (level: 'info' | 'warn' | 'error' | 'success', msg: string) => void
}

const BROADCAST_URL_RE = /(?:x\.com|twitter\.com)\/i\/broadcasts\/([A-Za-z0-9]+)/i
const STATUS_URL_RE = /(?:x\.com|twitter\.com)\/[^/]+\/status(?:es)?\/(\d+)/i
const M3U8_RE = /\.m3u8(?:[?#]|$)/i

function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

function parseTimeMs(v: unknown): number {
  const s = str(v)
  if (!s) return 0
  const t = Date.parse(s)
  return Number.isFinite(t) ? t : 0
}

/** 深度扫描对象中的全部字符串，收集匹配条件的地址 */
function collectUrls(obj: unknown, match: (s: string) => boolean, out: string[], depth = 0): void {
  if (depth > 8 || obj === null || obj === undefined) return
  if (typeof obj === 'string') {
    if (match(obj)) out.push(obj)
    return
  }
  if (Array.isArray(obj)) {
    for (const item of obj) collectUrls(item, match, out, depth + 1)
    return
  }
  if (typeof obj === 'object') {
    for (const v of Object.values(obj as AnyRec)) collectUrls(v, match, out, depth + 1)
  }
}

/** 解析直播源（自动识别形式并逐级降级） */
export async function resolveLiveSource(inputIn: string, hooks: ResolveLiveHooks = {}): Promise<ResolvedLive> {
  const input = (inputIn || '').trim()
  if (!input) throw new Error('直播源为空')

  // 1) m3u8 直链
  if (M3U8_RE.test(input)) {
    let label = '从链接读取：m3u8 直播流'
    try {
      label = '从链接读取：' + new URL(input).host
    } catch {
      /* ignore */
    }
    const fileName = input.split(/[?#]/)[0].split('/').pop() || ''
    return {
      id: fileName.replace(/\.m3u8$/i, '') || 'live',
      label,
      screenName: '',
      userName: '',
      userId: '',
      title: '',
      startedAt: 0,
      playlistUrl: input,
      isLive: undefined
    }
  }

  // 2) broadcast 链接或纯 id
  const bc = input.match(BROADCAST_URL_RE)
  const pureId = !bc && /^[A-Za-z0-9]{10,}$/.test(input) ? input : null
  const broadcastId = bc ? bc[1] : pureId
  if (broadcastId) return resolveBroadcast(broadcastId, hooks)

  // 3) 推文链接
  const tw = input.match(STATUS_URL_RE)
  if (tw) return resolveTweetLive(tw[1], hooks)

  throw new Error(
    '无法识别该直播源：支持 x.com/i/broadcasts/{id} 直播链接、直播推文链接或 .m3u8 直链（每行一个）'
  )
}

/** 新接口给出的确定性否定错误（不再降级旧接口） */
const DEFINITIVE_ERRORS = ['直播不存在或已删除', '接口未返回媒体标识', '接口未返回直播流地址']

/** 直播链接 -> 播放列表（优先 X 现役公开接口，网络类失败降级旧 Periscope 接口） */
async function resolveBroadcast(id: string, hooks: ResolveLiveHooks): Promise<ResolvedLive> {
  try {
    return await resolveBroadcastV2(id)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (DEFINITIVE_ERRORS.some((d) => msg.includes(d))) throw err
    hooks.onLog?.('warn', `X 直播接口解析失败（${msg}），尝试备用接口…`)
  }
  return resolveBroadcastLegacy(id, hooks)
}

/**
 * X 现役公开接口链（无需登录；对已结束回放与直播中均有效）：
 * 1) broadcasts/show.json?ids={id} -> 元数据（media_key / 主播 / 状态 / 标题 / 开始时间）
 * 2) live_video_stream/status/{media_key} -> source.noRedirectPlaybackUrl / location 即 m3u8 地址
 */
async function resolveBroadcastV2(id: string): Promise<ResolvedLive> {
  const http = getHttpClient()
  const metaRes = await http.get(
    `https://api.x.com/1.1/broadcasts/show.json?ids=${encodeURIComponent(id)}`,
    { responseType: 'json', timeout: 20000, headers: { referer: 'https://x.com/' } }
  )
  const broadcasts = ((metaRes.data || {}) as AnyRec).broadcasts as AnyRec | undefined
  const b = ((broadcasts || {})[id] || {}) as AnyRec
  if (Object.keys(b).length === 0) throw new Error('直播不存在或已删除')
  const mediaKey = str(b.media_key)
  if (!mediaKey) throw new Error('接口未返回媒体标识（该直播可能不支持回放）')

  const srcRes = await http.get(
    `https://api.x.com/1.1/live_video_stream/status/${encodeURIComponent(mediaKey)}`,
    { responseType: 'json', timeout: 20000, headers: { referer: 'https://x.com/' } }
  )
  const source = (((srcRes.data || {}) as AnyRec).source || {}) as AnyRec
  const hlsUrl = str(source.noRedirectPlaybackUrl) || str(source.location)
  if (!hlsUrl || !M3U8_RE.test(hlsUrl)) {
    throw new Error('接口未返回直播流地址（该直播可能已过期）')
  }

  const state = str(b.state).toLowerCase()
  const isLive =
    state.includes('run') || state.includes('live')
      ? true
      : state.includes('end') || state.includes('tim')
        ? false
        : undefined
  const stateText = isLive === true ? '直播中' : isLive === false ? '回放' : '未知状态'
  const screenName = str(b.username) || str(b.twitter_username)
  const startMs = Number(b.start_ms)
  return {
    id,
    label: `${screenName ? `@${screenName} ` : ''}直播（${stateText}）`,
    screenName,
    userName: str(b.user_display_name),
    userId: str(b.user_id) || str(b.twitter_user_id),
    title: str(b.status),
    startedAt: Number.isFinite(startMs) && startMs > 0 ? startMs : 0,
    playlistUrl: hlsUrl,
    isLive
  }
}

/** 旧 Periscope 公开接口（保留作为兜底；对部分历史直播仍可用） */
async function resolveBroadcastLegacy(id: string, hooks: ResolveLiveHooks): Promise<ResolvedLive> {
  try {
    const res = await getHttpClient().get(
      `https://proxsee.pscp.tv/api/v2/accessVideoPublic?broadcast_id=${encodeURIComponent(id)}`,
      { responseType: 'json', timeout: 20000, headers: { referer: 'https://x.com/' } }
    )
    const data = (res.data || {}) as AnyRec
    const hlsUrl = str(data.hls_url)
    const b = (data.broadcast || {}) as AnyRec
    if (hlsUrl && M3U8_RE.test(hlsUrl)) {
      const state = str(b.state)
      const user = (b.user || {}) as AnyRec
      const screenName = str(user.screen_name) || str(user.username)
      const nick = str(user.display_name) || str(user.name)
      const isLive = state === 'running' || state === 'live' ? true : state === 'ended' ? false : undefined
      const stateText = isLive === true ? '直播中' : isLive === false ? '回放' : '未知状态'
      return {
        id,
        label: `${screenName ? `@${screenName} ` : ''}直播（${stateText}）`,
        screenName,
        userName: nick,
        userId: str(user.id_str) || str(user.id),
        title: str(b.status) || str(b.title),
        startedAt: parseTimeMs(b.start_time) || parseTimeMs(b.started_at),
        playlistUrl: hlsUrl,
        isLive
      }
    }
    throw new Error('接口未返回直播流地址（该直播可能已过期或不存在）')
  } catch (err) {
    if (err instanceof Error && err.message.includes('接口未返回')) throw err
    const msg = err instanceof Error ? err.message : String(err)
    hooks.onLog?.('warn', `直播接口请求失败（${msg}）`)
    throw new Error(
      `无法获取该直播的流地址：${msg}。请确认链接有效；也可尝试该直播对应的推文链接`
    )
  }
}

/** 直播推文链接 -> 推文内嵌 m3u8 */
async function resolveTweetLive(tweetId: string, hooks: ResolveLiveHooks): Promise<ResolvedLive> {
  try {
    const res = await getHttpClient().get(
      `https://cdn.syndication.twimg.com/tweet-result?id=${encodeURIComponent(tweetId)}&token=a`,
      { responseType: 'text', timeout: 20000, headers: { referer: 'https://x.com/' } }
    )
    const data = JSON.parse(typeof res.data === 'string' ? res.data : JSON.stringify(res.data)) as AnyRec
    const urls: string[] = []
    collectUrls(data, (s) => M3U8_RE.test(s) && /^https?:\/\//i.test(s), urls)
    const unique = Array.from(new Set(urls))
    if (unique.length === 0) {
      throw new Error('该推文中没有找到可下载的 HLS 直播流（可能不是直播推文）')
    }
    // 优先取直播 / 视频 CDN 域名
    const pick =
      unique.find((u) => /video\.pscp\.tv|video\.twimg\.com|video\.twitter\.com/i.test(u)) || unique[0]
    const user = (data.user || {}) as AnyRec
    const screenName = str(user.screen_name)
    const nick = str(user.name)
    const text = str(data.text) || str(data.full_text)
    return {
      id: tweetId,
      label: `${screenName ? `@${screenName} ` : ''}直播推文`,
      screenName,
      userName: nick,
      userId: str(user.id_str),
      title: text,
      startedAt: parseTimeMs(data.created_at),
      playlistUrl: pick,
      isLive: undefined
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('没有找到')) throw err
    const msg = err instanceof Error ? err.message : String(err)
    hooks.onLog?.('warn', `推文接口请求失败（${msg}）`)
    throw new Error(`无法解析该推文中的直播流：${msg}`)
  }
}

/* ---------------- 用户直播扫描（Live 页：填 @账号自动获取其全部直播） ---------------- */

/** 扫描页数上限（每页 40 条推文，最多约 800 条；翻到底或达到上限即停止） */
const MAX_SCAN_PAGES = 20
const BROADCAST_IN_TEXT_RE = /\/i\/broadcasts\/([A-Za-z0-9]{8,})/g

/** 深度扫描推文对象，提取其中引用的 broadcast id（链接、卡片、正文等任意字段） */
export function extractBroadcastIds(rawTweet: unknown): string[] {
  let text = ''
  try {
    text = JSON.stringify(rawTweet) || ''
  } catch {
    return []
  }
  const ids: string[] = []
  for (const m of text.matchAll(BROADCAST_IN_TEXT_RE)) ids.push(m[1])
  return ids
}

export interface ScanUserResult {
  screenName: string
  name: string
  broadcasts: Array<{ id: string; url: string; title: string }>
  scannedTweets: number
}

/**
 * 扫描指定用户的历史推文，提取其发布（或转发引用）过的全部直播。
 * 用户名解析失败会直接抛错；扫描中途单页失败也会抛错（已找到的不丢失，由调用方提示）。
 */
export async function scanUserBroadcasts(
  input: string,
  hooks: ResolveLiveHooks = {}
): Promise<ScanUserResult> {
  const handle = normalizeUserHandle(input)
  if (!handle) throw new Error('无法识别用户名：请输入 @用户名 / 用户名 / 主页链接')
  const user = await resolveUser(handle, {
    onWait: (ms, reason) => hooks.onLog?.('warn', reason)
  })
  hooks.onLog?.('info', `已解析用户 @${user.screenName}，开始扫描其推文中的直播…`)

  const found = new Map<string, { id: string; url: string; title: string }>()
  let cursor: string | null = null
  let scanned = 0

  for (let page = 1; page <= MAX_SCAN_PAGES; page++) {
    const result = await fetchRawSearchPage(`from:${user.screenName}`, cursor, {
      onWait: (ms, reason) => hooks.onLog?.('warn', reason)
    })
    scanned += result.scannedCount
    for (const raw of result.tweets) {
      for (const id of extractBroadcastIds(raw)) {
        if (!found.has(id)) {
          found.set(id, { id, url: `https://x.com/i/broadcasts/${id}`, title: '' })
        }
      }
    }
    hooks.onLog?.('info', `已扫描 ${scanned} 条推文，累计找到 ${found.size} 个直播`)
    cursor = result.nextCursor
    if (!cursor || result.scannedCount === 0) break
  }

  return {
    screenName: user.screenName,
    name: user.name,
    broadcasts: [...found.values()],
    scannedTweets: scanned
  }
}

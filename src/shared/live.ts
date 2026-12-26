/**
 * X 直播相关：直播源识别、清洗与短标签（主进程 / 渲染层共用）
 *
 * 支持的直播源形式：
 * - 直播链接：https://x.com/i/broadcasts/{id}（含 twitter.com 域名）
 * - 直播推文链接：https://x.com/{用户}/status/{id}
 * - HLS 播放列表直链：https://....m3u8（高级用法）
 * - 纯 broadcast id：{id}（由软件自动补全为直播链接）
 *
 * 另支持「账号输入」：@用户名 / 用户名 / 主页链接（自动扫描其全部直播，见 classifyLiveInput）
 */

const BROADCAST_URL_RE = /(?:x\.com|twitter\.com)\/i\/broadcasts\/([A-Za-z0-9]+)/i
const STATUS_URL_RE = /(?:x\.com|twitter\.com)\/[^/]+\/status(?:es)?\/(\d+)/i
const M3U8_RE = /\.m3u8(?:[?#]|$)/i
const PURE_ID_RE = /^[A-Za-z0-9]{10,}$/
const USERNAME_RE = /^[A-Za-z0-9_]{1,15}$/
const PROFILE_URL_RE = /(?:twitter\.com|x\.com)\/([A-Za-z0-9_]{1,15})(?:[/?#]|$)/i
/** x.com 非用户主页的保留路径 */
const RESERVED_PATHS = new Set([
  'i',
  'home',
  'explore',
  'notifications',
  'messages',
  'settings',
  'search',
  'compose',
  'login',
  'intent',
  'share',
  'hashtag'
])

/** 判断一行输入是否为可识别的直播源 */
export function isLiveSource(input: string): boolean {
  const s = (input || '').trim()
  if (!s) return false
  if (M3U8_RE.test(s)) return true
  if (BROADCAST_URL_RE.test(s)) return true
  if (STATUS_URL_RE.test(s)) return true
  // 纯 broadcast id（避免误判短字符串，要求 10 位以上）
  if (PURE_ID_RE.test(s)) return true
  return false
}

/** 清洗直播源输入（逐行取用、过滤无效、去重） */
export function cleanLiveSources(inputs: string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of inputs) {
    const s = (raw || '').trim()
    if (!s || !isLiveSource(s)) continue
    const key = s.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(s)
  }
  return out
}

/** 直播源短标签（任务卡片、日志与任务详情展示用） */
export function liveSourceLabel(input: string): string {
  const s = (input || '').trim()
  const bc = s.match(BROADCAST_URL_RE)
  if (bc) return `broadcasts/${bc[1]}`
  const tw = s.match(STATUS_URL_RE)
  if (tw) return `推文 ${tw[1]}`
  if (M3U8_RE.test(s)) {
    try {
      return new URL(s).host
    } catch {
      return 'HLS 流'
    }
  }
  if (PURE_ID_RE.test(s)) return `broadcasts/${s}`
  return s.length > 36 ? `${s.slice(0, 33)}…` : s
}

/** 提取输入中的用户名（@name / name / 主页链接；无效返回 null） */
export function normalizeUserHandle(input: string): string | null {
  let s = (input || '').trim()
  if (!s) return null
  const m = s.match(PROFILE_URL_RE)
  if (m) s = m[1]
  s = s.replace(/^@+/, '')
  s = s.split(/[\s,/?#]/)[0]
  return USERNAME_RE.test(s) ? s : null
}

/**
 * 分类一行输入：
 * - 'source'：直播源（broadcasts / 推文 / m3u8 链接）
 * - 'user'：账号输入（@用户名 / 裸用户名 / 主页链接），由 Live 页扫描其全部直播
 * - null：无法识别
 */
export function classifyLiveInput(input: string): 'source' | 'user' | null {
  const s = (input || '').trim()
  if (!s) return null
  if (M3U8_RE.test(s) || BROADCAST_URL_RE.test(s) || STATUS_URL_RE.test(s)) return 'source'
  const urlMatch = s.match(PROFILE_URL_RE)
  if (urlMatch) {
    return RESERVED_PATHS.has(urlMatch[1].toLowerCase()) ? null : 'user'
  }
  // 裸串优先按用户名识别（直播请使用完整链接）
  const plain = s.replace(/^@+/, '')
  if (USERNAME_RE.test(plain)) return 'user'
  if (PURE_ID_RE.test(s)) return 'source'
  return null
}

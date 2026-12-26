/** 通用工具函数 */

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)))
}

/** 解析 Cookie 字符串为键值对 */
export function parseCookieMap(raw: string): Record<string, string> {
  const map: Record<string, string> = {}
  if (!raw) return map
  let s = raw.trim()
  // 容忍用户复制了 "cookie: " 前缀或换行
  s = s.replace(/^cookie\s*:\s*/i, '').replace(/[\r\n]+/g, '; ')
  for (const part of s.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const k = part.slice(0, idx).trim()
    const v = part.slice(idx + 1).trim()
    if (k) map[k] = v
  }
  return map
}

/** 对文件名 / 目录名片段做安全处理 */
export function sanitizeSegment(s: string, fallback = 'unknown'): string {
  let out = (s || '')
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
  if (!out) out = fallback
  if (out.length > 100) out = out.slice(0, 100)
  return out
}

/** 生成随机抖动毫秒数 */
export function jitter(maxMs: number): number {
  return Math.floor(Math.random() * Math.max(0, maxMs))
}

/** 从 twid cookie 中解析用户 ID（值形如 u%3D1234567890） */
export function parseUserIdFromTwid(twid: string | undefined): string | undefined {
  if (!twid) return undefined
  try {
    const decoded = decodeURIComponent(twid)
    const m = decoded.match(/u=(\d+)/)
    if (m) return m[1]
    const m2 = twid.match(/(\d{5,})/)
    return m2 ? m2[1] : undefined
  } catch {
    return undefined
  }
}

/** 格式化字节数为易读文本 */
export function formatBytes(n: number): string {
  if (!n || n <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  let v = n
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${units[i]}`
}

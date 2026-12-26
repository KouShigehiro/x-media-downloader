/**
 * X 接口端点解析：
 * 通过下载 x.com 页面及其客户端 JS，动态提取 GraphQL 操作的 queryId 与 Bearer Token，
 * 避免 X 更新接口后软件立即失效；结果会做本地缓存。
 */
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import { AxiosRequestConfig } from 'axios'
import { parseCookieMap } from './util'
import { plainGet, xRequest, XApiError } from './xClient'
import { getCookie } from './settings'
import { BROWSER_UA } from './xClient'

export const PUBLIC_BEARER_FALLBACK =
  'AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA'

/** 兜底 queryId（当动态解析失败时使用，随 X 前端更新可能失效；参考社区活跃项目定期值） */
const FALLBACK_OPS: Record<string, string> = {
  UserByScreenName: 'Gb-d6r0vxPOADdG62OEBpQ',
  UserMedia: 'VyudDWQnr9vJNw7GasFz2g',
  UserByRestId: 'xvmVfRLmnr1alc5f2dib0Q',
  SearchTimeline: 'hyPfJYJ_XAtDYoslQc-Rgg',
  Following: 'qGZZDF3mp91q7X22s3HxpA'
}

/** 解析目标：找到这些操作即可停止早退 */
const TARGET_OPS = ['UserByScreenName', 'UserMedia', 'UserByRestId', 'SearchTimeline', 'Following']

interface EndpointCache {
  resolvedAt: number
  bearer: string
  ops: Record<string, string>
}

let cache: EndpointCache | null = null
let resolving: Promise<EndpointCache> | null = null

const CACHE_TTL = 24 * 60 * 60 * 1000
const MAX_JS_FILES = 32

function cachePath(): string {
  return join(app.getPath('userData'), 'endpoints-cache.json')
}

function loadDiskCache(): EndpointCache | null {
  try {
    if (existsSync(cachePath())) {
      const raw = JSON.parse(readFileSync(cachePath(), 'utf-8')) as EndpointCache
      if (raw && raw.ops && Object.keys(raw.ops).length > 0) return raw
    }
  } catch {
    /* ignore */
  }
  return null
}

function saveDiskCache(c: EndpointCache): void {
  try {
    writeFileSync(cachePath(), JSON.stringify(c), 'utf-8')
  } catch {
    /* ignore */
  }
}

export function invalidateEndpoints(): void {
  cache = null
  resolving = null
}

/**
 * 从页面 HTML 提取客户端 JS 地址。兼容三种构建：
 * - 新版 Vite（x-web）：脚本以 modulepreload/entry 直接写在 HTML 中
 * - responsive-web：脚本直接链接
 * - 旧版 webpack：HTML 内嵌 chunk 映射（数字 ID -> hash 表 + 名称表），需要重建 URL
 */
function extractScriptUrls(html: string): string[] {
  const urls = new Set<string>()
  for (const m of html.matchAll(/https:\/\/[\w.-]+\/x-web\/[\w./-]+\.js/g)) urls.add(m[0])
  for (const m of html.matchAll(/https:\/\/[\w.-]+\/responsive-web\/client-web\/[\w./-]+\.js/g)) {
    urls.add(m[0])
  }
  const legacyMain = html.match(/\/client-web\/main\.([^."']+)\.js/)
  if (legacyMain) urls.add(`https://abs.twimg.com/responsive-web/client-web/main.${legacyMain[1]}.js`)

  // hash 表的值为 7 或 16 位小写十六进制（用于与名称表区分）；文件名格式为 {name}.{hash}a.js
  const hashMap = new Map<string, string>()
  for (const m of html.matchAll(/(\d+):"([0-9a-f]{7}|[0-9a-f]{16})"/g)) hashMap.set(m[1], m[2])
  const nameMap = new Map<string, string>()
  for (const m of html.matchAll(/(\d+):"([^"]+)"/g)) {
    if (!/^(?:[0-9a-f]{7}|[0-9a-f]{16})$/.test(m[2])) nameMap.set(m[1], m[2])
  }
  for (const [id, hash] of hashMap) {
    const name = nameMap.get(id) || id
    urls.add(`https://abs.twimg.com/responsive-web/client-web/${name}.${hash}a.js`)
  }
  return Array.from(urls)
}

/** 从 JS 中发现引用的其它 chunk（ESM 相对引用 + 裸文件名引用），按当前文件 URL 解析 */
function discoverChunkUrls(js: string, baseUrl: string): string[] {
  const found = new Set<string>()
  const patterns = [
    /(?:from|import)\s*\(?\s*["`']((?:\.{1,2}\/)[^"`']+?\.js)["`']/g,
    /["`']([A-Za-z0-9._-]+\.js)["`']/g
  ]
  for (const re of patterns) {
    for (const m of js.matchAll(re)) {
      try {
        const abs = new URL(m[1], baseUrl).toString()
        if (/\/x-web\/|\/responsive-web\//.test(abs)) found.add(abs)
      } catch {
        /* 无效引用忽略 */
      }
    }
  }
  return Array.from(found)
}

function isRelevantChunk(url: string): boolean {
  if (/\/i18n\//.test(url) || /\/icons\//.test(url) || /react-syntax-highlighter/.test(url)) return false
  if (!/\.js(?:[?#]|$)/.test(url)) return false
  return true
}

function extractFromJs(js: string, ops: Record<string, string>, state: { bearer?: string }): void {
  // queryId 在打包产物中的两种形态：
  // 1) {queryId:"xxx",operationName:"Yyy"}（旧 webpack 构建，两种字段顺序都可能出现）
  // 2) params:{id:"xxx",...,name:"Yyy",...,operationKind:"query"}（新版构建）
  for (const m of js.matchAll(/queryId\s*:\s*["`]([\w-]+)["`][\s\S]{0,64}?operationName\s*:\s*["`](\w+)["`]/g)) {
    ops[m[2]] = m[1]
  }
  for (const m of js.matchAll(/operationName\s*:\s*["`](\w+)["`][\s\S]{0,64}?queryId\s*:\s*["`]([\w-]+)["`]/g)) {
    ops[m[1]] = m[2]
  }
  for (const m of js.matchAll(
    /params\s*:\s*\{\s*id\s*:\s*["`]([^"`]+)["`][\s\S]{0,240}?name\s*:\s*["`]([\w-]+)["`][\s\S]{0,160}?operationKind\s*:/g
  )) {
    ops[m[2]] = m[1]
  }
  if (!state.bearer) {
    const b = js.match(/Bearer\s+(A{10,}[A-Za-z0-9%_-]+)/)
    if (b) state.bearer = b[1]
  }
}

async function resolveFromWeb(): Promise<EndpointCache> {
  const cookie = getCookie()

  // 1. 拉取首页 HTML（带 Cookie 以拿到登录态的完整页面；X 对登录/匿名会话会返回不同构建）
  const htmlRes = await plainGet('https://x.com/', {
    headers: {
      'user-agent': BROWSER_UA,
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      ...(cookie ? { cookie } : {})
    }
  } as AxiosRequestConfig)
  const html = String(htmlRes.data || '')
  const scriptUrls = extractScriptUrls(html)
  if (scriptUrls.length === 0) {
    if (/\/cdn-cgi\/challenge-platform\//.test(html)) {
      throw new XApiError('x.com 返回了人机校验页面，请稍后重试或配置代理')
    }
    throw new XApiError('未能从 x.com 页面找到客户端脚本，接口解析失败')
  }

  const ops: Record<string, string> = {}
  const state: { bearer?: string } = {}
  const fetched = new Set<string>()
  const queue = scriptUrls.filter(isRelevantChunk)
  const hasAllTargets = (): boolean => TARGET_OPS.every((op) => ops[op])

  // 2. 广度优先下载 chunk，找到全部目标操作即提前结束
  while (queue.length > 0 && fetched.size < MAX_JS_FILES && !hasAllTargets()) {
    const batch = queue.splice(0, 8).filter((u) => !fetched.has(u) && isRelevantChunk(u))
    if (batch.length === 0) continue
    await Promise.all(
      batch.map(async (url) => {
        if (fetched.size >= MAX_JS_FILES) return
        fetched.add(url)
        try {
          const res = await plainGet(url, {
            headers: { 'user-agent': BROWSER_UA, referer: 'https://x.com/' }
          })
          const contentType = String(res.headers?.['content-type'] || '')
          if (contentType && !/javascript|text\/plain/i.test(contentType)) return
          const js = String(res.data || '')
          extractFromJs(js, ops, state)
          for (const c of discoverChunkUrls(js, url)) {
            if (!fetched.has(c)) queue.push(c)
          }
        } catch {
          /* 单个 chunk 失败不影响整体 */
        }
      })
    )
  }

  if (Object.keys(ops).length === 0) throw new XApiError('未能解析出任何接口定义')
  return {
    resolvedAt: Date.now(),
    bearer: state.bearer || PUBLIC_BEARER_FALLBACK,
    ops
  }
}

export async function resolveEndpoints(force = false): Promise<EndpointCache> {
  if (!force && cache && Date.now() - cache.resolvedAt < CACHE_TTL) return cache
  if (!force && resolving) return resolving
  if (!force) {
    const disk = loadDiskCache()
    if (disk && Date.now() - disk.resolvedAt < CACHE_TTL && disk.ops && disk.ops.UserMedia) {
      cache = disk
      return disk
    }
  }
  resolving = (async () => {
    try {
      const c = await resolveFromWeb()
      cache = c
      saveDiskCache(c)
      return c
    } catch {
      // 解析失败时退回磁盘缓存或内置兜底，避免完全不可用（若兜底也已失效，会在请求时得到 404 并提示）
      const disk = loadDiskCache()
      if (disk && disk.ops) {
        cache = disk
        return disk
      }
      const fallback: EndpointCache = {
        resolvedAt: 0,
        bearer: PUBLIC_BEARER_FALLBACK,
        ops: { ...FALLBACK_OPS }
      }
      cache = fallback
      return fallback
    } finally {
      resolving = null
    }
  })()
  return resolving
}

/** 组装带鉴权的接口请求头 */
export function apiHeaders(bearer: string, cookie: string): Record<string, string> {
  const map = parseCookieMap(cookie)
  const ct0 = map['ct0'] || ''
  return {
    authorization: `Bearer ${bearer}`,
    'x-csrf-token': ct0,
    'x-twitter-auth-type': 'OAuth2Session',
    'x-twitter-active-user': 'yes',
    'x-twitter-client-language': 'zh-cn',
    'content-type': 'application/json',
    accept: '*/*',
    origin: 'https://x.com',
    referer: 'https://x.com/',
    cookie
  }
}

function throwGraphqlErrors(data: unknown): void {
  const d = data as { errors?: Array<{ message?: string }> }
  if (d && Array.isArray(d.errors) && d.errors.length > 0) {
    const msg = d.errors.map((e) => e.message || '未知错误').join('；')
    throw new XApiError(`接口返回错误：${msg}`)
  }
}

export interface GraphqlHooks {
  onWait?: (ms: number, reason: string) => void
  abortSignal?: AbortSignal
}

/** 执行 GraphQL 操作（自动补全 queryId、鉴权头、404 时自动重解析接口） */
export async function graphql<T = unknown>(
  opName: string,
  variables: Record<string, unknown>,
  features: Record<string, boolean> | null,
  hooks: GraphqlHooks = {},
  fieldToggles?: Record<string, boolean>
): Promise<T> {
  const run = async (force: boolean): Promise<T> => {
    const ep = await resolveEndpoints(force)
    // 动态解析结果缺失该操作时（如沿用旧版磁盘缓存），退回内置兜底 queryId
    const queryId = ep.ops[opName] || FALLBACK_OPS[opName]
    if (!queryId) throw new XApiError(`未能找到接口 ${opName} 的定义，请稍后重试`)
    const cookie = getCookie()
    if (!cookie) throw new XApiError('尚未配置 Cookie', undefined, { isAuthError: true })
    const url = `https://x.com/i/api/graphql/${queryId}/${opName}`
    const body: Record<string, unknown> = { variables }
    if (features) body.features = features
    if (fieldToggles) body.fieldToggles = fieldToggles
    const res = await xRequest<T>({ method: 'POST', url, data: body, headers: apiHeaders(ep.bearer, cookie) }, {
      onWait: hooks.onWait,
      abortSignal: hooks.abortSignal,
      opName
    })
    throwGraphqlErrors(res.data)
    return res.data
  }
  try {
    return await run(false)
  } catch (err) {
    if (err instanceof XApiError && err.status === 404) {
      invalidateEndpoints()
      return await run(true)
    }
    throw err
  }
}

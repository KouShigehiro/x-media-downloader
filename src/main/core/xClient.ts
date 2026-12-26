/** 限速 HTTP 客户端：代理支持、自动限速、429 退避、错误归类 */
import axios, { AxiosInstance, AxiosRequestConfig, AxiosResponse } from 'axios'
import { HttpsProxyAgent } from 'https-proxy-agent'
import { SocksProxyAgent } from 'socks-proxy-agent'
import { LatencyResult, RateStateInfo } from '../../shared/types'
import { getSettings } from './settings'
import { jitter, sleep } from './util'

export const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

export class XApiError extends Error {
  status?: number
  isAuthError: boolean
  isRateLimit: boolean
  constructor(message: string, status?: number, opts?: { isAuthError?: boolean; isRateLimit?: boolean }) {
    super(message)
    this.status = status
    this.isAuthError = !!opts?.isAuthError
    this.isRateLimit = !!opts?.isRateLimit
  }
}

let instance: AxiosInstance | null = null
let instanceProxyKey = '__unset__'
let instanceProxyEnabled = false

/** 代理开关：false 时强制直连（用于访问 X 本身之外的下载 CDN 等） */
export function resetHttpClients(): void {
  instance = null
  instanceProxyKey = '__unset__'
  instanceProxyEnabled = false
}

export function getHttpClient(): AxiosInstance {
  const { proxyUrl } = getSettings()
  const key = proxyUrl || '__direct__'
  if (instance && instanceProxyKey === key) return instance

  const config: AxiosRequestConfig = {
    timeout: Math.max(5000, getSettings().requestTimeoutMs || 30000),
    maxRedirects: 5,
    headers: {
      'user-agent': BROWSER_UA,
      'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8'
    }
  }
  const useProxySetting = getSettings().proxyUrl
  if (useProxySetting) {
    try {
      const agent = /^socks/i.test(useProxySetting)
        ? new SocksProxyAgent(useProxySetting)
        : new HttpsProxyAgent(useProxySetting)
      config.httpAgent = agent
      config.httpsAgent = agent
      config.proxy = false
    } catch {
      /* 代理配置无效时按直连处理 */
    }
  }
  instance = axios.create(config)
  instanceProxyKey = key
  instanceProxyEnabled = true
  return instance
}

/* ---------------- 自动限速 ---------------- */

let nextAllowedAt = 0

export interface RateSnapshot {
  remaining: number
  limit: number
  reset: number
}
let lastRate: RateSnapshot | null = null
/** 各 GraphQL 端点的独立限速状态（X 对每个端点单独计数） */
const opRateState = new Map<string, RateSnapshot>()
/** 各端点的额度阻塞截止时间（该端点额度耗尽时等待到重置） */
const opBlockedUntil = new Map<string, number>()

/** 重置限速状态（切换账号 / 更换代理后调用，接口额度按账号独立） */
export function resetRateState(): void {
  nextAllowedAt = 0
  opBlockedUntil.clear()
  opRateState.clear()
  lastRate = null
}

function extractRateSnapshot(headers: Record<string, unknown>): RateSnapshot | null {
  const get = (k: string): string | undefined => {
    const v = headers[k]
    return typeof v === 'string' ? v : Array.isArray(v) ? String(v[0]) : undefined
  }
  const remaining = Number(get('x-rate-limit-remaining'))
  const limit = Number(get('x-rate-limit-limit'))
  const reset = Number(get('x-rate-limit-reset'))
  if (!Number.isFinite(remaining) || !Number.isFinite(reset) || !(reset > 0)) return null
  return { remaining, limit: Number.isFinite(limit) ? limit : 0, reset }
}

function applyRateHeaders(headers: Record<string, unknown>, opName?: string): void {
  const s = getSettings()
  const baseSleep = Math.max(s.minSleepMs, 500) * Math.max(s.sleepMultiplier, 1)
  const snap = extractRateSnapshot(headers)
  if (snap) {
    lastRate = snap
    if (opName) opRateState.set(opName, snap)
    // 自动策略：端点剩余额度紧张（小于 10% 或少于 5 次）时，仅该端点等待到额度重置；
    // 固定间隔策略：忽略响应头额度，仅按最小休眠 × 倍率控制节奏
    if ((s.rateLimitStrategy || 'auto') === 'auto') {
      const tight = snap.limit > 0 ? snap.remaining <= Math.max(3, snap.limit * 0.1) : snap.remaining <= 5
      if (tight) {
        const blockedUntil = snap.reset * 1000 + 3000
        if (opName) {
          opBlockedUntil.set(opName, Math.max(opBlockedUntil.get(opName) || 0, blockedUntil))
        } else {
          nextAllowedAt = Math.max(nextAllowedAt, blockedUntil)
        }
      }
    }
  }
  // 全局请求间隔（两种策略都遵守；固定间隔即“最小休眠 × 倍率”的固定节奏）
  nextAllowedAt = Math.max(nextAllowedAt, Date.now() + Math.round(baseSleep + jitter(baseSleep * 0.2)))
}

async function waitUntilAllowed(opName?: string, onWait?: (ms: number, reason: string) => void): Promise<void> {
  const now = Date.now()
  const opBlock = opName ? opBlockedUntil.get(opName) || 0 : 0
  const until = Math.max(nextAllowedAt, opBlock)
  if (now < until) {
    const ms = until - now
    if (ms > 3000) {
      const reason =
        opBlock > nextAllowedAt
          ? `接口 ${opName} 额度紧张，按限速策略等待 ${Math.round(ms / 1000)} 秒后继续`
          : `按限速策略等待 ${Math.round(ms / 1000)} 秒后继续`
      onWait?.(ms, reason)
    }
    await sleep(ms)
  }
}

export function getLastRateSnapshot(): RateSnapshot | null {
  return lastRate
}

/** 汇总限速状态（供设置页与状态展示） */
export function getRateState(): RateStateInfo {
  const now = Date.now()
  let waitMs = Math.max(0, nextAllowedAt - now)
  for (const t of opBlockedUntil.values()) waitMs = Math.max(waitMs, t - now)
  return { last: lastRate, waitMs: Math.max(0, waitMs) }
}

/* ---------------- 请求封装 ---------------- */

export interface RequestHooks {
  /** 休眠等待时回调（用于提示 UI） */
  onWait?: (ms: number, reason: string) => void
  /** 是否跳过休眠（一次性操作，如验证 Cookie） */
  skipSleep?: boolean
  /** 最多重试次数（默认取设置的 maxRetries，缺省 10） */
  retries?: number
  /** 请求所属 GraphQL 端点名（用于端点级限速跟踪） */
  opName?: string
  /** 无需 429 长退避（例如非接口类请求） */
  abortSignal?: AbortSignal
}

export async function xRequest<T = unknown>(
  cfg: AxiosRequestConfig,
  hooks: RequestHooks = {}
): Promise<AxiosResponse<T>> {
  const retries = hooks.retries ?? Math.max(1, getSettings().maxRetries ?? 10)
  let attempt = 0
  for (;;) {
    if (!hooks.skipSleep) await waitUntilAllowed(hooks.opName, hooks.onWait)
    try {
      const res = await getHttpClient().request<T>({ ...cfg, signal: hooks.abortSignal })
      applyRateHeaders(res.headers as Record<string, unknown>, hooks.opName)
      return res
    } catch (err: unknown) {
      const e = err as {
        response?: { status: number; headers?: Record<string, unknown>; data?: unknown }
        code?: string
        message?: string
      }
      const resp = e.response
      if (resp) {
        const status = resp.status
        if (status === 429) {
          const reset = Number(resp.headers?.['x-rate-limit-reset'] || 0)
          const rawWait = reset > 0 ? reset * 1000 - Date.now() + 3000 : 15 * 60 * 1000
          // 保守退避：最少 5 分钟、最多 30 分钟（参考蓝鸟猎手「风险管理」的 429 建议）
          const waitMs = Math.min(Math.max(rawWait, 5 * 60 * 1000), 30 * 60 * 1000)
          if (hooks.opName) {
            opBlockedUntil.set(hooks.opName, Math.max(opBlockedUntil.get(hooks.opName) || 0, Date.now() + waitMs))
          }
          const autoRetryMax = Math.min(retries, 3)
          if (attempt < autoRetryMax) {
            attempt++
            hooks.onWait?.(waitMs, '触发 X 接口限速（429），等待后自动重试')
            await sleep(waitMs + jitter(5000))
            continue
          }
          throw new XApiError(
            '请求被 X 限速（429）：可能请求过快或达到每日浏览上限。建议等待半小时以上再继续，或次日 / 更换账号重试',
            status,
            { isRateLimit: true }
          )
        }
        if (status === 401 || status === 403) {
          throw new XApiError('Cookie 无效或已过期，请重新登录 X 并获取新的 Cookie', status, {
            isAuthError: true
          })
        }
        if (status === 404) {
          throw new XApiError('接口返回 404：接口定义可能已更新', status)
        }
        if (status >= 500 && attempt < retries) {
          attempt++
          await sleep(3000 * attempt + jitter(1000))
          continue
        }
        throw new XApiError(`请求失败（HTTP ${status}）`, status)
      }
      if (attempt < retries) {
        attempt++
        await sleep(2500 * attempt + jitter(1000))
        continue
      }
      throw new XApiError(`网络请求失败：${e.code || e.message || '未知错误'}`)
    }
  }
}

/** 不带限速的简单 GET（用于拉取 x.com 页面/js 等资源） */
export async function plainGet(url: string, cfg: AxiosRequestConfig = {}): Promise<AxiosResponse> {
  return getHttpClient().get(url, {
    responseType: 'text',
    ...cfg,
    headers: { 'user-agent': BROWSER_UA, ...(cfg.headers || {}) }
  })
}

/* ---------------- 网络延迟检测 ---------------- */

/** 对 X 接口域做轻量往返延迟检测（连续 3 次，返回各次耗时与最小值/平均值） */
export async function pingLatency(): Promise<LatencyResult> {
  const samples: number[] = []
  let lastError = ''
  for (let i = 0; i < 3; i++) {
    const t0 = Date.now()
    try {
      await getHttpClient().get('https://api.x.com/robots.txt', {
        timeout: 10000,
        // robots.txt 返回 200/403/404 都算连通（收到响应即可测量往返耗时）
        validateStatus: () => true,
        headers: { 'user-agent': BROWSER_UA }
      })
      samples.push(Date.now() - t0)
    } catch (err) {
      lastError = (err as { message?: string }).message || '网络不可达'
    }
    if (i < 2) await sleep(300)
  }
  if (samples.length === 0) {
    return { ok: false, samples: [], minMs: 0, avgMs: 0, error: lastError || '网络不可达' }
  }
  const minMs = Math.min(...samples)
  const avgMs = Math.round(samples.reduce((a, b) => a + b, 0) / samples.length)
  return { ok: true, samples, minMs, avgMs }
}

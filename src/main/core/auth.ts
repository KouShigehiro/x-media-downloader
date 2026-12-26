/** Cookie 解析与验证 */
import { CookieValidateResult } from '../../shared/types'
import { parseCookieMap, parseUserIdFromTwid } from './util'
import { xRequest, XApiError } from './xClient'
import { PUBLIC_BEARER_FALLBACK, apiHeaders } from './endpoints'

export interface ParsedCookie {
  raw: string
  map: Record<string, string>
  userId?: string
  hasAuthToken: boolean
  hasCt0: boolean
}

export function parseCookie(raw: string): ParsedCookie {
  const map = parseCookieMap(raw)
  return {
    raw: raw.trim(),
    map,
    userId: parseUserIdFromTwid(map['twid']),
    hasAuthToken: !!map['auth_token'],
    hasCt0: !!map['ct0']
  }
}

/**
 * 验证 Cookie 并获取账号信息。
 * 优先使用 v1.1 verify_credentials / settings 接口；失败时退化为解析 twid。
 */
export async function validateCookie(raw: string): Promise<CookieValidateResult> {
  const parsed = parseCookie(raw)
  if (!parsed.hasAuthToken || !parsed.hasCt0) {
    return {
      ok: false,
      error: 'Cookie 中缺少 auth_token 或 ct0，请确认复制了完整的 Cookie 字符串'
    }
  }

  const headers = apiHeaders(PUBLIC_BEARER_FALLBACK, parsed.raw)
  const commonParams = {
    include_entities: false,
    skip_status: true,
    include_email: false
  }

  // 1) verify_credentials
  try {
    const res = await xRequest<{ screen_name?: string; id_str?: string; name?: string }>(
      {
        method: 'GET',
        url: 'https://x.com/i/api/1.1/account/verify_credentials.json',
        params: commonParams,
        headers
      },
      { skipSleep: true, retries: 1 }
    )
    if (res.data?.screen_name) {
      return { ok: true, screenName: res.data.screen_name, userId: res.data.id_str || parsed.userId }
    }
  } catch (err) {
    if (err instanceof XApiError && err.isAuthError) {
      return { ok: false, error: 'Cookie 已失效或账号被限制（HTTP 401/403），请重新获取 Cookie' }
    }
  }

  // 2) account/settings
  try {
    const res = await xRequest<{ screen_name?: string; user_id?: string }>(
      {
        method: 'GET',
        url: 'https://x.com/i/api/1.1/account/settings.json',
        params: { ...commonParams, include_mention_filter: false },
        headers
      },
      { skipSleep: true, retries: 1 }
    )
    if (res.data?.screen_name) {
      return { ok: true, screenName: res.data.screen_name, userId: res.data.user_id || parsed.userId }
    }
  } catch (err) {
    if (err instanceof XApiError && err.isAuthError) {
      return { ok: false, error: 'Cookie 已失效或账号被限制（HTTP 401/403），请重新获取 Cookie' }
    }
  }

  // 3) 无法通过接口确认时，只要含有效结构（twid 可解析）就先视为可用，提示用户
  if (parsed.userId) {
    return {
      ok: true,
      userId: parsed.userId,
      error: '已保存 Cookie，但暂未获取到账号名（接口暂不可用，可稍后在下载任务中验证）'
    }
  }

  return { ok: false, error: 'Cookie 验证失败：可能是网络问题或 Cookie 不完整，请重试' }
}

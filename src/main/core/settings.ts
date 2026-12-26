/** 应用设置存储（JSON 文件 + safeStorage 加密 Cookie） */
import { app, safeStorage } from 'electron'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs'
import { dirname, join } from 'path'
import { AppSettings, CookieAccount, defaultSettings, LEGACY_DEFAULTS } from '../../shared/types'

let cached: AppSettings | null = null

/** 旧版默认模板迁移（{screenName} 语法 -> %POST_TIME% 语法，对齐 x-spider） */
function migrateLegacyTemplates(s: AppSettings): void {
  for (const m of LEGACY_DEFAULTS) {
    if (s[m.key] === m.from) s[m.key] = m.to
  }
}

function settingsPath(): string {
  return join(app.getPath('userData'), 'settings.json')
}

export function getSettings(): AppSettings {
  if (cached) return cached
  const def = defaultSettings()
  def.downloadDir = join(app.getPath('downloads'), 'XMediaDownloader')
  try {
    if (existsSync(settingsPath())) {
      const raw = JSON.parse(readFileSync(settingsPath(), 'utf-8')) as Partial<AppSettings>
      cached = { ...def, ...raw }
      if (!cached.downloadDir) cached.downloadDir = def.downloadDir
      migrateLegacyTemplates(cached)
      return cached
    }
  } catch {
    /* 配置损坏时回落默认值 */
  }
  cached = def
  return cached
}

export function saveSettings(partial: Partial<AppSettings>): AppSettings {
  const merged = { ...getSettings(), ...partial }
  cached = merged
  try {
    const p = settingsPath()
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, JSON.stringify(merged, null, 2), 'utf-8')
  } catch {
    /* 写入失败时仅保存在内存 */
  }
  return merged
}

/** 加密 Cookie 字符串（空串表示清除） */
function encryptCookieField(raw: string): string {
  const trimmed = (raw || '').trim()
  if (!trimmed) return ''
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return safeStorage.encryptString(trimmed).toString('base64')
    }
    return 'plain:' + Buffer.from(trimmed, 'utf-8').toString('base64')
  } catch {
    return 'plain:' + Buffer.from(trimmed, 'utf-8').toString('base64')
  }
}

/** 解密 Cookie 字段（兼容 safeStorage 不可用时的 plain: 前缀） */
function decryptCookieField(encrypted: string): string {
  if (!encrypted) return ''
  try {
    if (encrypted.startsWith('plain:')) {
      return Buffer.from(encrypted.slice(6), 'base64').toString('utf-8')
    }
    return safeStorage.decryptString(Buffer.from(encrypted, 'base64'))
  } catch {
    return ''
  }
}

/** 加密保存主账号 Cookie（空串表示清除） */
export function setCookie(raw: string): void {
  saveSettings({ encryptedCookie: encryptCookieField(raw) })
}

/* ---------------- Cookie 池（多账号支持） ---------------- */

let cookieOverride: string | null = null

/** 请求级 Cookie 覆盖（任务绑定账号 / 锁推自动切换账号时使用；null 恢复活动账号） */
export function setCookieOverride(raw: string | null): void {
  cookieOverride = raw || null
}

export function getCookieOverride(): string | null {
  return cookieOverride
}

/** 按当前活动账号读取 Cookie（活动为池账号时读池，失败回落主账号） */
export function getActiveCookie(): string {
  const s = getSettings()
  const activeId = s.activeCookieId || 'primary'
  if (activeId !== 'primary') {
    const account = (s.cookiePool || []).find((a) => a.id === activeId)
    if (account) return decryptCookieField(account.encryptedCookie)
  }
  return decryptCookieField(s.encryptedCookie)
}

/** 读取指定账号的 Cookie（'primary' 或池账号 id；不存在时返回 ''） */
export function getAccountCookie(id: string): string {
  const s = getSettings()
  if (!id || id === 'primary') return decryptCookieField(s.encryptedCookie)
  const account = (s.cookiePool || []).find((a) => a.id === id)
  return account ? decryptCookieField(account.encryptedCookie) : ''
}

/** 切换当前活动账号（'' 或 'primary' = 主账号） */
export function setActiveCookieId(id: string): AppSettings {
  return saveSettings({ activeCookieId: id || 'primary' })
}

/** 向 Cookie 池添加账号（返回新账号 id） */
export function addPoolCookie(raw: string, name: string): string {
  const s = getSettings()
  const account: CookieAccount = {
    id: `acc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    name: (name || '').trim() || '未命名账号',
    encryptedCookie: encryptCookieField(raw),
    createdAt: Date.now()
  }
  saveSettings({ cookiePool: [...(s.cookiePool || []), account] })
  return account.id
}

/** 从 Cookie 池移除账号；若移除的是当前活动账号则回退主账号 */
export function removePoolCookie(id: string): AppSettings {
  const s = getSettings()
  const pool = (s.cookiePool || []).filter((a) => a.id !== id)
  const activeCookieId = (s.activeCookieId || 'primary') === id ? 'primary' : s.activeCookieId
  return saveSettings({ cookiePool: pool, activeCookieId })
}

/** 读取解密 Cookie（优先级：请求级覆盖 > 当前活动账号 > 主账号） */
export function getCookie(): string {
  if (cookieOverride) return cookieOverride
  return getActiveCookie()
}

export function hasCookie(): boolean {
  return !!getCookie()
}

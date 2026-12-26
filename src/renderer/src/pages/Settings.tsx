import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AppSettings,
  AppInfo,
  CloseAction,
  CookiePoolItem,
  DEFAULT_FILE_NAME_TEMPLATE,
  ImageQuality,
  LatencyResult,
  RATE_LIMIT_STRATEGY_LABELS,
  RateLimitStrategy,
  RateStateInfo,
  VideoQuality
} from '@shared/types'
import { EXAMPLE_NAMING_VARS, renderFileName, renderTemplate, TEMPLATE_VARIABLES } from '@shared/naming'
import { useApp } from '@renderer/lib/store'
import { Segmented, Switch } from '@renderer/components/ui'
import { formatClock } from '@renderer/lib/format'

export default function Settings(): JSX.Element {
  const settings = useApp((s) => s.settings)
  const setSettings = useApp((s) => s.setSettings)
  const cookie = useApp((s) => s.cookie)
  const setCookieState = useApp((s) => s.setCookieState)
  const pushToast = useApp((s) => s.pushToast)

  const [draft, setDraft] = useState<AppSettings | null>(settings)
  const [cookieRaw, setCookieRaw] = useState('')
  const [cookieName, setCookieName] = useState('')
  const [validating, setValidating] = useState(false)
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  const [poolList, setPoolList] = useState<CookiePoolItem[]>([])
  const [netChecking, setNetChecking] = useState(false)
  const [latency, setLatency] = useState<LatencyResult | null>(null)
  const [rateInfo, setRateInfo] = useState<RateStateInfo | null>(null)

  useEffect(() => {
    setDraft(settings)
    setCookieName(settings?.cookieName || '')
  }, [settings])

  useEffect(() => {
    void window.api.app.info().then(setAppInfo)
  }, [])

  useEffect(() => {
    void window.api.cookie.pool.list().then(setPoolList)
  }, [settings])

  const dirty = useMemo(() => {
    if (!draft || !settings) return false
    return JSON.stringify(draft) !== JSON.stringify(settings)
  }, [draft, settings])

  const update = (partial: Partial<AppSettings>): void => {
    setDraft((d) => (d ? { ...d, ...partial } : d))
  }

  const save = async (): Promise<void> => {
    if (!draft) return
    const saved = await window.api.settings.save(draft)
    setSettings(saved)
    pushToast('设置已保存', 'success')
  }

  const validate = async (): Promise<void> => {
    const raw = cookieRaw.trim()
    if (!raw) {
      pushToast('请先粘贴 Cookie 字符串', 'warn')
      return
    }
    setValidating(true)
    try {
      const res = await window.api.cookie.validate(raw)
      if (res.ok) {
        pushToast(res.screenName ? `Cookie 有效：@${res.screenName}` : 'Cookie 已保存（未获取到账号名）', 'success')
        if (res.screenName) setCookieName(res.screenName)
        await window.api.cookie.save(raw, res.screenName || cookieName || '')
        setCookieState({ hasCookie: true, name: res.screenName || cookieName || '' })
        setCookieRaw('')
        setPoolList(await window.api.cookie.pool.list())
        if (res.error) pushToast(res.error, 'warn')
      } else {
        pushToast(res.error || 'Cookie 验证失败', 'error')
      }
    } catch (err) {
      pushToast(`验证失败：${(err as Error).message}`, 'error')
    } finally {
      setValidating(false)
    }
  }

  const clearCookie = async (): Promise<void> => {
    await window.api.cookie.clear()
    setCookieState({ hasCookie: false, name: '' })
    setCookieRaw('')
    setCookieName('')
    setPoolList(await window.api.cookie.pool.list())
    pushToast('已清除主账号 Cookie', 'success')
  }

  /* ---------- Cookie 池（多账号） ---------- */

  const addPool = async (): Promise<void> => {
    const raw = cookieRaw.trim()
    if (!raw) {
      pushToast('请先粘贴 Cookie 字符串', 'warn')
      return
    }
    setValidating(true)
    try {
      const res = await window.api.cookie.pool.add(raw)
      setPoolList(res.list)
      if (res.ok) {
        pushToast(res.screenName ? `已加入 Cookie 池：@${res.screenName}` : '账号已加入 Cookie 池', 'success')
        setCookieRaw('')
      } else {
        pushToast(res.error || '加入失败', 'error')
      }
    } catch (err) {
      pushToast(`加入失败：${(err as Error).message}`, 'error')
    } finally {
      setValidating(false)
    }
  }

  const removePool = async (id: string): Promise<void> => {
    setPoolList(await window.api.cookie.pool.remove(id))
    pushToast('已从 Cookie 池移除该账号', 'success')
  }

  const setActivePool = async (id: string): Promise<void> => {
    setPoolList(await window.api.cookie.pool.setActive(id))
    pushToast('已切换当前使用的账号', 'success')
  }

  /* ---------- 网络状态检测 ---------- */

  const checkNetwork = async (): Promise<void> => {
    setNetChecking(true)
    try {
      const [ping, rate] = await Promise.all([window.api.net.ping(), window.api.net.rateState()])
      setLatency(ping)
      setRateInfo(rate)
    } catch (err) {
      pushToast(`检测失败：${(err as Error).message}`, 'error')
    } finally {
      setNetChecking(false)
    }
  }

  const chooseDir = async (): Promise<void> => {
    const dir = await window.api.settings.chooseDir()
    if (dir) update({ downloadDir: dir })
  }

  /* ---------- 模板变量点击插入 ---------- */
  const fileInputRef = useRef<HTMLInputElement>(null)
  const folderInputRef = useRef<HTMLInputElement>(null)
  const [insertTarget, setInsertTarget] = useState<'file' | 'folder'>('file')

  /** 将 %变量% 插入到最后聚焦的模板输入框（输入框未聚焦时追加到末尾） */
  const insertVariable = (varName: string): void => {
    if (!draft) return
    const isFile = insertTarget === 'file'
    const el = isFile ? fileInputRef.current : folderInputRef.current
    const current = isFile ? draft.fileNameTemplate : draft.folderTemplate
    const focused = !!el && document.activeElement === el
    const start = focused && el.selectionStart !== null ? el.selectionStart : current.length
    const end = focused && el.selectionEnd !== null ? el.selectionEnd : current.length
    const token = `%${varName}%`
    const next = current.slice(0, start) + token + current.slice(end)
    if (isFile) update({ fileNameTemplate: next })
    else update({ folderTemplate: next })
    requestAnimationFrame(() => {
      if (!el) return
      el.focus()
      const pos = start + token.length
      el.setSelectionRange(pos, pos)
    })
  }

  if (!draft) {
    return (
      <div className="page">
        <div className="spinner" />
      </div>
    )
  }

  return (
    <div className="page">
      <div className="flex items-center justify-between" style={{ marginTop: 20 }}>
        <div>
          <div className="page-title" style={{ margin: 0 }}>
            设置
          </div>
          <div className="page-sub" style={{ marginBottom: 0 }}>
            所有配置仅保存在本机，Cookie 使用系统级加密存储
          </div>
        </div>
        <button className="btn primary focusable" disabled={!dirty} onClick={() => void save()}>
          {dirty ? '保存设置' : '已保存'}
        </button>
      </div>

      <div className="settings-grid mt-24">
        {/* ------------ 账号管理（主账号 + Cookie 池） ------------ */}
        <div className="card settings-card">
          <h3>账号管理</h3>
          <div className="hint" style={{ marginTop: 0 }}>
            统一管理主账号与 Cookie 池：列表中可查看账号状态、切换「当前使用账号」、移除账号；下方粘贴
            Cookie 验证后，可保存为主账号或加入池。批量下载时可在「新建任务」页指定使用哪个账号；锁推（受限推文）仅某个账号可见时，可自动调用有权限的账号完成下载。
          </div>

          <div className="flex items-center gap-12 mb-16" style={{ marginTop: 10 }}>
            {cookie.hasCookie ? (
              <span className="chip green">
                <span className="dot" />
                Cookie 已配置{cookie.name ? ` · @${cookie.name}` : ''}
              </span>
            ) : (
              <span className="chip red">
                <span className="dot" />
                尚未配置 Cookie
              </span>
            )}
          </div>

          <div>
            {poolList.map((a) => (
              <div
                key={a.id}
                className="flex items-center justify-between"
                style={{
                  padding: '8px 12px',
                  borderRadius: 10,
                  background: a.active ? 'rgba(10,132,255,0.14)' : 'rgba(255,255,255,0.045)',
                  marginBottom: 8
                }}
              >
                <div className="flex items-center gap-8" style={{ minWidth: 0 }}>
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: '50%',
                      flexShrink: 0,
                      background: a.hasCookie ? 'var(--green)' : 'var(--red)'
                    }}
                  />
                  <span style={{ fontWeight: 600, fontSize: 13.5 }}>
                    {a.isPrimary ? `主账号${a.name ? ` · @${a.name}` : ''}` : `@${a.name}`}
                  </span>
                  {a.active ? (
                    <span className="chip blue" style={{ padding: '2px 10px', fontSize: 11.5 }}>
                      使用中
                    </span>
                  ) : null}
                  {!a.hasCookie ? (
                    <span className="chip gray" style={{ padding: '2px 10px', fontSize: 11.5 }}>
                      无 Cookie
                    </span>
                  ) : null}
                </div>
                <div className="flex gap-8">
                  {!a.active ? (
                    <button className="btn mini focusable" onClick={() => void setActivePool(a.id)}>
                      设为当前
                    </button>
                  ) : null}
                  {a.isPrimary && a.hasCookie ? (
                    <button className="btn mini danger focusable" onClick={() => void clearCookie()}>
                      清除
                    </button>
                  ) : null}
                  {!a.isPrimary ? (
                    <button className="btn mini danger focusable" onClick={() => void removePool(a.id)}>
                      移除
                    </button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>

          <div className="field" style={{ marginTop: 12 }}>
            <div className="field-label">添加 / 更新账号</div>
            <textarea
              className="text-area"
              rows={4}
              placeholder="在此粘贴从浏览器复制的完整 Cookie 字符串（需包含 auth_token 与 ct0）"
              value={cookieRaw}
              onChange={(e) => setCookieRaw(e.target.value)}
            />
          </div>
          <div className="flex items-center gap-12 mt-16" style={{ flexWrap: 'wrap' }}>
            <input
              className="text-input"
              style={{ width: 200 }}
              placeholder="账号备注名（可选）"
              value={cookieName}
              onChange={(e) => setCookieName(e.target.value)}
            />
            <button className="btn primary focusable" onClick={() => void validate()} disabled={validating}>
              {validating ? '验证中…' : '保存为主账号'}
            </button>
            <button className="btn focusable" onClick={() => void addPool()} disabled={validating}>
              加入 Cookie 池
            </button>
          </div>
          <div className="hint">
            获取方法：浏览器登录 x.com → 开发者工具（F12）→ 网络面板 → 刷新页面 → 点击任意 *.json 请求 → 复制请求头中的
            Cookie 值。
            <a
              className="focusable"
              style={{ color: 'var(--accent)', cursor: 'pointer', marginLeft: 6, outline: 'none' }}
              onClick={() =>
                void window.api.library.openExternal('https://bhr.96neko.work/articles/how-to-get-cookie-string')
              }
            >
              查看图文教程
            </a>
          </div>
          <div className="hint">
            安全提示：Cookie 等同于账号访问权限，请勿分享给他人。软件仅在本地加密保存，不会上传到任何服务器。账号自动化操作存在一定风控风险，请合理设置限速。
          </div>

          <div className="setting-row">
            <div>
              <div className="label">锁推自动切换账号</div>
              <div className="desc">抓取遇到受限（锁推）用户时，自动尝试 Cookie 池中能访问该用户的账号</div>
            </div>
            <Switch
              checked={draft.autoSwitchAccount !== false}
              onChange={(v) => update({ autoSwitchAccount: v })}
              label="锁推自动切换账号"
            />
          </div>
        </div>

        {/* ------------ 下载设置 ------------ */}
        <div className="card settings-card">
          <h3>下载设置</h3>

          <div className="field">
            <div className="field-label">保存目录</div>
            <div className="flex gap-8">
              <input className="text-input" readOnly value={draft.downloadDir} />
              <button className="btn focusable nowrap" onClick={() => void chooseDir()}>
                选择目录
              </button>
            </div>
          </div>

          <div className="setting-row">
            <div className="label">图片质量</div>
            <Segmented<ImageQuality>
              value={draft.imageQuality}
              onChange={(v) => update({ imageQuality: v })}
              options={[
                { value: 'orig', label: '原图' },
                { value: '4096', label: '4K' },
                { value: 'large', label: '大图' },
                { value: 'medium', label: '中图' }
              ]}
            />
          </div>

          <div className="setting-row">
            <div className="label">视频质量</div>
            <Segmented<VideoQuality>
              value={draft.videoQuality}
              onChange={(v) => update({ videoQuality: v })}
              options={[
                { value: 'best', label: '最佳' },
                { value: '1080', label: '1080p' },
                { value: '720', label: '720p' },
                { value: '480', label: '480p' }
              ]}
            />
          </div>

          <div className="setting-row">
            <div>
              <div className="label">包含转推 / 引用媒体</div>
            </div>
            <Switch checked={draft.includeRetweets} onChange={(v) => update({ includeRetweets: v })} />
          </div>

          <div className="setting-row">
            <div>
              <div className="label">跳过已下载文件</div>
              <div className="desc">长期更新同一用户时避免重复下载</div>
            </div>
            <Switch checked={draft.skipExisting} onChange={(v) => update({ skipExisting: v })} />
          </div>

          <div className="field mt-16">
            <div className="field-label">文件名模板</div>
            <input
              ref={fileInputRef}
              className="text-input mono"
              value={draft.fileNameTemplate}
              onFocus={() => setInsertTarget('file')}
              onChange={(e) => update({ fileNameTemplate: e.target.value })}
            />
            <div className="hint">
              使用 %变量% 语法（与 x-spider 一致，如默认模板
              <span className="mono"> {DEFAULT_FILE_NAME_TEMPLATE}</span>）；未包含 %EXT% 时自动追加扩展名。
              示例渲染：
              <span className="mono" style={{ color: 'var(--accent)' }}>
                {' '}
                {renderFileName(draft.fileNameTemplate, EXAMPLE_NAMING_VARS)}
              </span>
            </div>
            <div className="hint" style={{ marginTop: 10 }}>
              点击变量插入到「{insertTarget === 'file' ? '文件名模板' : '文件夹模板'}」（点击对应输入框即可切换插入目标）：
            </div>
            <div className="flex gap-8" style={{ flexWrap: 'wrap', marginTop: 8 }}>
              {TEMPLATE_VARIABLES.map((v) => (
                <span
                  key={v.name}
                  className="chip gray clickable"
                  title={`${v.desc}（示例：${v.example}） · 点击插入`}
                  style={{ fontSize: 11.5, padding: '3px 10px' }}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => insertVariable(v.name)}
                >
                  %{v.name}%
                </span>
              ))}
            </div>
            <div className="hint">
              带参数的变量：%POST_TIME,d=1%（仅日期） · %CONTENT,t=16%（截断字数）；将鼠标悬停在变量上可查看说明。
            </div>
          </div>

          <div className="field">
            <div className="field-label">文件夹模板（子目录聚合）</div>
            <input
              ref={folderInputRef}
              className="text-input mono"
              value={draft.folderTemplate}
              onFocus={() => setInsertTarget('folder')}
              onChange={(e) => update({ folderTemplate: e.target.value })}
            />
            <div className="hint">
              例如 %USER_SCREEN_NAME%（默认）让每个用户的文件自动归入以其用户名命名的文件夹；
              也可组合多级目录，如 %USER_SCREEN_NAME%/%POST_TIME,d=1% 按用户和日期分组。留空则全部保存到根目录。示例渲染：
              <span className="mono" style={{ color: 'var(--accent)' }}>
                {' '}
                {renderTemplate(draft.folderTemplate, EXAMPLE_NAMING_VARS) || '(下载根目录)'}
              </span>
            </div>
          </div>
        </div>

        {/* ------------ 网络与请求限速 ------------ */}
        <div className="card settings-card">
          <h3>网络与请求限速</h3>

          <div className="field">
            <div className="field-label">代理地址</div>
            <input
              className="text-input mono"
              placeholder="例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:7890（留空为直连）"
              value={draft.proxyUrl}
              onChange={(e) => update({ proxyUrl: e.target.value.trim() })}
            />
            <div className="hint">无法直连 X 的网络环境请在此配置代理；建议固定 IP，频繁切换 IP 可能触发风控</div>
          </div>

          <div className="setting-row">
            <div style={{ minWidth: 0 }}>
              <div className="label">网络状态检测</div>
              <div className="desc">
                {latency
                  ? latency.ok
                    ? `延迟 ${latency.avgMs} ms（最低 ${latency.minMs} ms，共 ${latency.samples.length} 次） · ${
                        latency.avgMs < 300 ? '良好' : latency.avgMs < 800 ? '一般' : '较慢'
                      }`
                    : `检测失败：${latency.error || '未知错误，请检查代理配置'}`
                  : '检测到 api.x.com 的请求往返延迟，以及最近的接口限速状态，用于判断网络与接口连通性'}
              </div>
              {rateInfo ? (
                <div className="desc" style={{ marginTop: 4 }}>
                  {rateInfo.waitMs > 0
                    ? `当前限速等待中，约 ${Math.ceil(rateInfo.waitMs / 1000)} 秒后可继续请求`
                    : rateInfo.last
                      ? `最近接口额度：剩余 ${rateInfo.last.remaining} / ${rateInfo.last.limit}，重置于 ${formatClock(rateInfo.last.reset * 1000)}`
                      : '本次会话暂无接口限速记录'}
                </div>
              ) : null}
            </div>
            <button className="btn focusable nowrap" disabled={netChecking} onClick={() => void checkNetwork()}>
              {netChecking ? '检测中…' : '开始检测'}
            </button>
          </div>

          <div className="setting-row">
            <div>
              <div className="label">限速策略</div>
              <div className="desc">
                自动：根据 X 返回的限速信息动态调整请求间隔（推荐）；固定：始终按「最小休眠 × 倍率」间隔请求
              </div>
            </div>
            <Segmented<RateLimitStrategy>
              value={draft.rateLimitStrategy || 'auto'}
              onChange={(v) => update({ rateLimitStrategy: v })}
              options={[
                { value: 'auto', label: RATE_LIMIT_STRATEGY_LABELS.auto, title: '自动跟随 X 接口返回的限速信息' },
                { value: 'fixed', label: RATE_LIMIT_STRATEGY_LABELS.fixed, title: '固定使用最小休眠 × 倍率的间隔' }
              ]}
            />
          </div>

          <div className="setting-row">
            <div>
              <div className="label">最小休眠时间（毫秒）</div>
              <div className="desc">两个接口请求之间的最短间隔，越大越安全</div>
            </div>
            <input
              className="text-input"
              style={{ width: 130, textAlign: 'right' }}
              type="number"
              min={500}
              step={500}
              value={draft.minSleepMs}
              onChange={(e) => update({ minSleepMs: Math.max(500, Number(e.target.value) || 500) })}
            />
          </div>

          <div className="setting-row">
            <div>
              <div className="label">休眠倍率</div>
              <div className="desc">自动计算出的间隔乘以该倍率，推荐 1.5</div>
            </div>
            <input
              className="text-input"
              style={{ width: 130, textAlign: 'right' }}
              type="number"
              min={1}
              step={0.1}
              value={draft.sleepMultiplier}
              onChange={(e) => update({ sleepMultiplier: Math.max(1, Number(e.target.value) || 1) })}
            />
          </div>

          <div className="setting-row">
            <div>
              <div className="label">最大重试次数</div>
              <div className="desc">接口请求与文件下载失败后的自动重试上限，推荐 10</div>
            </div>
            <input
              className="text-input"
              style={{ width: 130, textAlign: 'right' }}
              type="number"
              min={1}
              max={20}
              value={draft.maxRetries ?? 10}
              onChange={(e) => update({ maxRetries: Math.min(20, Math.max(1, Number(e.target.value) || 10)) })}
            />
          </div>

          <div className="setting-row">
            <div>
              <div className="label">请求超时（毫秒）</div>
              <div className="desc">单个接口请求的最长等待时间，网络较差时可适当调大，默认 30000</div>
            </div>
            <input
              className="text-input"
              style={{ width: 130, textAlign: 'right' }}
              type="number"
              min={5000}
              step={1000}
              value={draft.requestTimeoutMs ?? 30000}
              onChange={(e) =>
                update({ requestTimeoutMs: Math.min(120000, Math.max(5000, Number(e.target.value) || 30000)) })
              }
            />
          </div>

          <div className="setting-row">
            <div>
              <div className="label">媒体下载并发数</div>
              <div className="desc">同时下载的文件数量，默认 3</div>
            </div>
            <input
              className="text-input"
              style={{ width: 130, textAlign: 'right' }}
              type="number"
              min={1}
              max={8}
              value={draft.downloadConcurrency}
              onChange={(e) =>
                update({ downloadConcurrency: Math.min(8, Math.max(1, Number(e.target.value) || 3)) })
              }
            />
          </div>

          <div className="hint" style={{ marginTop: 14 }}>
            风控说明（参考「蓝鸟猎手」风险管理方案）：自动策略会跟随 X 接口返回的限速信息调整请求间隔；出现 429
            限流时自动退避 5~30 分钟并最多重试 3 次。若仍被限制，请更换 Cookie 池中的账号，或等待次日再试；建议保持出口
            IP 固定，频繁切换 IP 会显著增加风控概率。
          </div>
        </div>

        {/* ------------ 窗口与托盘 ------------ */}
        <div className="card settings-card">
          <h3>窗口与托盘</h3>
          <div className="setting-row">
            <div>
              <div className="label">关闭主窗口时</div>
              <div className="desc">关闭窗口不会中断下载；程序可最小化到右下角托盘继续在后台运行</div>
            </div>
            <Segmented<CloseAction>
              value={draft.closeAction || 'ask'}
              onChange={(v) => update({ closeAction: v })}
              options={[
                { value: 'ask', label: '每次询问' },
                { value: 'tray', label: '最小化到托盘' },
                { value: 'quit', label: '直接退出' }
              ]}
            />
          </div>
          <div className="hint" style={{ marginTop: 4 }}>
            选择「每次询问」时，点击关闭会自动弹出确认框（可勾选记住选择）；托盘图标右键菜单可随时
            显示 / 隐藏主窗口或退出程序，双击托盘图标可恢复主窗口。
          </div>
        </div>

        {/* ------------ 关于 ------------ */}
        <div className="card settings-card">
          <h3>关于</h3>
          <div className="setting-row">
            <div className="label">版本</div>
            <div className="dim">v{appInfo?.version || '1.2.4'}</div>
          </div>
          <div className="setting-row">
            <div className="label">发布者</div>
            <div className="dim">Kou Shigehiro</div>
          </div>
          <div className="setting-row">
            <div className="label">运行环境</div>
            <div className="dim">Electron {appInfo?.electronVersion || '—'}</div>
          </div>
          <div className="setting-row">
            <div className="label">界面风格</div>
            <div className="dim">Apple TV (tvOS) · 方向键导航</div>
          </div>
          <div className="field-label mt-16">使用提示</div>
          <div className="hint" style={{ marginTop: 0 }}>
            · 使用 ↑ ↓ ← → 方向键在卡片间移动焦点，Enter 确认，Esc 返回；
            <br />· 下载任务可在「任务」页随时暂停 / 继续；种子任务串行执行，避免并发过高触发风控；
            <br />· GIF 动图会以 MP4 格式保存，可直接播放；
            <br />· 本软件仅供个人学习与数据备份使用，请遵守平台条款，风险自负。
          </div>
        </div>
      </div>
    </div>
  )
}

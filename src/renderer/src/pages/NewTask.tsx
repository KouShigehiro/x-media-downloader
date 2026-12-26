import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AppSettings,
  CookiePoolItem,
  FollowingExportFormat,
  FollowingExportResult,
  FollowingLogItem,
  ImageQuality,
  SegmentStep,
  TaskMode,
  TaskOptions,
  VideoQuality
} from '@shared/types'
import { useApp } from '@renderer/lib/store'
import { Segmented, Switch } from '@renderer/components/ui'

function parseUsernames(raw: string): { valid: string[]; invalid: string[] } {
  const valid: string[] = []
  const invalid: string[] = []
  const seen = new Set<string>()
  for (const line of raw.split(/[\r\n,;，；\s]+/)) {
    const s = line.trim()
    if (!s) continue
    let name = s
    const urlMatch = s.match(/(?:twitter\.com|x\.com)\/([A-Za-z0-9_]{1,15})/i)
    if (urlMatch) name = urlMatch[1]
    name = name.replace(/^@+/, '').split(/[/?#]/)[0]
    if (/^[A-Za-z0-9_]{1,15}$/.test(name)) {
      const lower = name.toLowerCase()
      if (!seen.has(lower)) {
        seen.add(lower)
        valid.push(name)
      }
    } else {
      invalid.push(s)
    }
  }
  return { valid, invalid }
}

function todayStr(): string {
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function formatClock(t: number): string {
  const d = new Date(t)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

export default function NewTask(): JSX.Element {
  const settings = useApp((s) => s.settings)
  const setSettings = useApp((s) => s.setSettings)
  const cookie = useApp((s) => s.cookie)
  const setTab = useApp((s) => s.setTab)
  const pushToast = useApp((s) => s.pushToast)

  const [raw, setRaw] = useState('')
  const [creating, setCreating] = useState(false)
  const [mode, setMode] = useState<TaskMode>('latest')
  const [autoStart, setAutoStart] = useState(true)
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState(todayStr())
  const [segStep, setSegStep] = useState<SegmentStep>('month')
  const [cookieAccountId, setCookieAccountId] = useState('')
  const [poolList, setPoolList] = useState<CookiePoolItem[]>([])
  const fileRef = useRef<HTMLInputElement>(null)

  // 关注列表导出状态
  const [expRaw, setExpRaw] = useState('')
  const [expFormat, setExpFormat] = useState<FollowingExportFormat>('txt')
  const [expRunning, setExpRunning] = useState(false)
  const [expStatus, setExpStatus] = useState('')
  const [expCount, setExpCount] = useState(0)
  const [expPages, setExpPages] = useState(0)
  const [expLogs, setExpLogs] = useState<FollowingLogItem[]>([])
  const [expResult, setExpResult] = useState<FollowingExportResult | null>(null)

  useEffect(() => {
    void window.api.cookie.pool.list().then(setPoolList)
  }, [])

  useEffect(() => {
    const offProgress = window.api.events.onFollowingProgress((p) => {
      setExpStatus(p.message)
      setExpPages(p.pages)
      setExpCount(p.count)
    })
    const offLog = window.api.events.onFollowingLog((item) => {
      setExpLogs((prev) => [...prev.slice(-199), item])
    })
    return () => {
      offProgress()
      offLog()
    }
  }, [])

  const { valid, invalid } = useMemo(() => parseUsernames(raw), [raw])
  const exportName = useMemo(() => parseUsernames(expRaw).valid[0] || '', [expRaw])

  const update = async (partial: Partial<AppSettings>): Promise<void> => {
    const saved = await window.api.settings.save(partial)
    setSettings(saved)
  }

  const pickFile = (): void => {
    fileRef.current?.click()
  }

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    const text = await f.text()
    setRaw((prev) => (prev ? `${prev}\n${text}` : text))
  }

  const create = async (): Promise<void> => {
    if (!settings) return
    if (!cookie.hasCookie) {
      pushToast('请先在设置页配置 Cookie', 'warn')
      setTab('settings')
      return
    }
    if (valid.length === 0) {
      pushToast('请输入至少一个有效的用户名', 'warn')
      return
    }
    if (mode === 'archive' && !autoStart) {
      if (!startDate) {
        pushToast('请选择开始日期，或勾选「自动使用注册时间」', 'warn')
        return
      }
      if (startDate >= endDate) {
        pushToast('开始日期必须早于结束日期', 'warn')
        return
      }
    }
    const options: TaskOptions = {
      mode,
      imageQuality: settings.imageQuality,
      videoQuality: settings.videoQuality,
      includeRetweets: settings.includeRetweets,
      maxTweetsPerUser: settings.maxTweetsPerUser,
      ...(cookieAccountId ? { cookieAccountId } : {}),
      ...(mode === 'archive' ? { startDate: autoStart ? '' : startDate, endDate, segmentStep: segStep } : {})
    }
    setCreating(true)
    try {
      const created = await window.api.tasks.create(valid, options)
      pushToast(
        mode === 'archive'
          ? `已创建 ${created.length} 个日期分段下载任务，开始抓取全部历史`
          : `已创建 ${created.length} 个任务，开始下载`,
        'success'
      )
      setRaw('')
      setTab('tasks')
    } catch (err) {
      pushToast(`创建失败：${(err as Error).message}`, 'error')
    } finally {
      setCreating(false)
    }
  }

  const startExport = async (): Promise<void> => {
    if (!cookie.hasCookie) {
      pushToast('请先在设置页配置 Cookie', 'warn')
      setTab('settings')
      return
    }
    if (!exportName) {
      pushToast('请输入有效的 X 用户名', 'warn')
      return
    }
    if (expRunning) return
    setExpRunning(true)
    setExpLogs([])
    setExpResult(null)
    setExpStatus('准备中 ...')
    setExpPages(0)
    setExpCount(0)
    try {
      const res = await window.api.following.export(exportName, expFormat)
      setExpResult(res)
      setExpStatus('')
      if (res.ok) {
        pushToast(`导出完成：共 ${res.total ?? 0} 个账号`, 'success')
      } else if (res.canceled) {
        pushToast('已取消导出', 'info')
      } else {
        pushToast(res.message || '导出失败', 'error')
      }
    } catch (err) {
      pushToast(`导出失败：${(err as Error).message}`, 'error')
    } finally {
      setExpRunning(false)
    }
  }

  const cancelExport = (): void => {
    void window.api.following.cancel()
  }

  const revealExport = (): void => {
    if (expResult?.path) void window.api.library.reveal(expResult.path)
  }

  if (!settings) {
    return (
      <div className="page">
        <div className="page-title">新建任务</div>
        <div className="spinner" />
      </div>
    )
  }

  return (
    <div className="page">
      <div className="page-title">新建任务</div>
      <div className="page-sub">
        输入一个或多个 X 用户名（每行一个，支持 @用户名 或主页链接），系统将为每个用户创建独立的下载任务并依次执行。
      </div>

      <div className="settings-grid">
        <div className="card settings-card">
          <h3>下载模式</h3>

          <div className="setting-row">
            <div>
              <div className="label">抓取方式</div>
              <div className="desc">
                {mode === 'latest'
                  ? '抓取该用户媒体时间线的全部内容（持续向更旧方向翻页抓全）'
                  : '高级搜索按日期分段抓取，适合下载从注册到现在的全部历史'}
              </div>
            </div>
            <Segmented<TaskMode>
              value={mode}
              onChange={setMode}
              options={[
                { value: 'latest', label: '最新媒体', title: '直接抓取 UserMedia 时间线，持续向更旧方向翻页抓取全部媒体内容' },
                { value: 'archive', label: '全部历史·日期分段', title: '高级搜索按日期分段抓取全部历史推文' }
              ]}
            />
          </div>

          {mode === 'archive' ? (
            <>
              <div className="setting-row">
                <div>
                  <div className="label">自动使用用户注册时间作为开始日期</div>
                  <div className="desc">
                    开启后自动获取该用户的注册时间作为开始日期，抓取从注册日到结束日期的全部推文（推荐）
                  </div>
                </div>
                <Switch checked={autoStart} onChange={setAutoStart} label="自动使用注册时间" />
              </div>

              <div className="setting-row">
                <div>
                  <div className="label">开始日期</div>
                  <div className="desc">
                    {autoStart ? '创建任务时自动解析该用户的注册时间' : '手动指定开始日期（YYYY-MM-DD）'}
                  </div>
                </div>
                <input
                  className="text-input"
                  style={{ width: 170, colorScheme: 'dark' }}
                  type="date"
                  value={startDate}
                  disabled={autoStart}
                  onChange={(e) => setStartDate(e.target.value)}
                />
              </div>

              <div className="setting-row">
                <div>
                  <div className="label">结束日期</div>
                  <div className="desc">抓取截止到该日期（不含当天之后）</div>
                </div>
                <input
                  className="text-input"
                  style={{ width: 170, colorScheme: 'dark' }}
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                />
              </div>

              <div className="setting-row">
                <div>
                  <div className="label">步进日期（分段粒度）</div>
                  <div className="desc">粒度越细分段越多，抓取更完整但耗时更长；细分可降低搜索窗口截断概率</div>
                </div>
                <Segmented<SegmentStep>
                  value={segStep}
                  onChange={setSegStep}
                  options={[
                    { value: 'day', label: '1 天', title: '每天一个分段，最完整、最慢' },
                    { value: 'week', label: '7 天', title: '每 7 天一个分段，均衡效率与完整度' },
                    { value: 'month', label: '1 月', title: '每月一个分段（默认），速度最快' }
                  ]}
                />
              </div>

              <div className="hint">
                日期分段下载使用高级搜索接口，从最早的推文开始逐段翻页，
                可突破普通时间线只能回溯约两千条推文的限制；速度较慢但更完整，
                建议将「每个用户扫描上限」设为 0（不限制）。重复运行会自动跳过已下载的文件。
              </div>
            </>
          ) : null}
        </div>

        <div className="card settings-card">
          <h3>目标用户</h3>
          <textarea
            className="text-area"
            rows={8}
            placeholder={'GenshinImpact\n@hollow_ll\nhttps://x.com/elonmusk'}
            value={raw}
            onChange={(e) => setRaw(e.target.value)}
          />
          <div className="flex items-center justify-between mt-8">
            <div className="hint" style={{ marginTop: 0 }}>
              已识别 <b style={{ color: 'var(--green)' }}>{valid.length}</b> 个有效用户
              {invalid.length > 0 ? (
                <span style={{ color: 'var(--orange)' }}>，{invalid.length} 个无法识别（将忽略）</span>
              ) : null}
            </div>
            <button className="btn mini focusable" onClick={pickFile}>
              导入 TXT
            </button>
            <input ref={fileRef} type="file" accept=".txt,text/plain" hidden onChange={onFile} />
          </div>
          {valid.length > 0 ? (
            <div className="flex gap-8 mt-16" style={{ flexWrap: 'wrap' }}>
              {valid.slice(0, 30).map((u) => (
                <span key={u} className="chip blue">
                  @{u}
                </span>
              ))}
              {valid.length > 30 ? <span className="chip gray">+{valid.length - 30}</span> : null}
            </div>
          ) : null}
        </div>

        <div className="card settings-card">
          <h3>下载选项</h3>

          <div className="setting-row">
            <div>
              <div className="label">下载账号</div>
              <div className="desc">
                指定用 Cookie 池中的哪个账号执行本任务；默认跟随设置页的「当前使用账号」，锁推内容可指定有权限的账号
              </div>
            </div>
            <select
              className="text-input"
              style={{ width: 230, colorScheme: 'dark' }}
              value={cookieAccountId}
              onChange={(e) => setCookieAccountId(e.target.value)}
            >
              <option value="">跟随当前使用账号</option>
              {poolList
                .filter((a) => a.hasCookie)
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.isPrimary ? `主账号${a.name ? ` · @${a.name}` : ''}` : `@${a.name}`}
                  </option>
                ))}
            </select>
          </div>

          <div className="setting-row">
            <div>
              <div className="label">图片质量</div>
              <div className="desc">原图为上传分辨率，其余按长边裁剪</div>
            </div>
            <Segmented<ImageQuality>
              value={settings.imageQuality}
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
            <div>
              <div className="label">视频质量</div>
              <div className="desc">按可用清晰度自动匹配，不存在时回退最高可用</div>
            </div>
            <Segmented<VideoQuality>
              value={settings.videoQuality}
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
              <div className="desc">下载转推与被引用推文中附带的图片和视频</div>
            </div>
            <Switch checked={settings.includeRetweets} onChange={(v) => update({ includeRetweets: v })} />
          </div>

          <div className="setting-row">
            <div>
              <div className="label">每个用户扫描上限</div>
              <div className="desc">
                {mode === 'archive'
                  ? '日期分段模式下建议设为 0（不限制），否则会在到达上限后提前结束'
                  : '最多扫描多少条推文（0 为不限制，媒体页通常最多约 2000 条）'}
              </div>
            </div>
            <input
              className="text-input"
              style={{ width: 120, textAlign: 'right' }}
              type="number"
              min={0}
              max={5000}
              value={settings.maxTweetsPerUser}
              onChange={(e) => update({ maxTweetsPerUser: Math.max(0, Number(e.target.value) || 0) })}
            />
          </div>

          <div className="hint">
            保存目录、命名模板、限速与代理等更多选项，请前往「设置」页调整。
          </div>

          <div className="mt-24">
            <button className="btn primary large focusable" disabled={creating || valid.length === 0} onClick={create}>
              {creating ? '创建中…' : `创建 ${valid.length || ''} 个任务并开始`}
            </button>
          </div>
        </div>

        <div className="card settings-card">
          <h3>导出关注列表</h3>

          <div className="setting-row">
            <div>
              <div className="label">目标账号</div>
              <div className="desc">导出该账号的关注（Following）列表，无需创建下载任务</div>
            </div>
            <input
              className="text-input"
              style={{ width: 230 }}
              placeholder="@GenshinImpact"
              value={expRaw}
              disabled={expRunning}
              onChange={(e) => setExpRaw(e.target.value)}
            />
          </div>

          <div className="setting-row">
            <div>
              <div className="label">导出格式</div>
              <div className="desc">
                {expFormat === 'txt'
                  ? 'TXT：按锁推/公开分组，每行一个账号（可再次导入用户名列表）'
                  : 'XLSX：表格含用户名、昵称、账号类型、简介、粉丝数、关注数、注册时间与用户ID'}
              </div>
            </div>
            <Segmented<FollowingExportFormat>
              value={expFormat}
              onChange={setExpFormat}
              options={[
                { value: 'txt', label: 'TXT 文本' },
                { value: 'xlsx', label: 'XLSX 表格' }
              ]}
            />
          </div>

          <div className="flex items-center gap-8 mt-16" style={{ flexWrap: 'wrap' }}>
            <button className="btn primary focusable" disabled={expRunning || !exportName} onClick={() => void startExport()}>
              {expRunning ? '导出中…' : '开始导出'}
            </button>
            {expRunning ? (
              <button className="btn focusable" onClick={cancelExport}>
                取消
              </button>
            ) : null}
            {!expRunning && expResult?.ok && expResult.path ? (
              <button className="btn focusable" onClick={revealExport}>
                打开所在文件夹
              </button>
            ) : null}
          </div>

          {expRunning || expStatus ? (
            <div className="flex items-center gap-8 mt-12">
              {expRunning ? <div className="spinner" style={{ width: 13, height: 13, borderWidth: 2 }} /> : null}
              <div className="faint" style={{ fontSize: 12.5 }}>
                {expStatus || '导出中 ...'}
                {expPages > 0 ? ` · 第 ${expPages} 页 · 已抓取 ${expCount} 个` : ''}
              </div>
            </div>
          ) : null}

          {!expRunning && expResult ? (
            expResult.ok ? (
              <div className="hint" style={{ color: 'var(--green)' }}>
                导出完成：共 {expResult.total ?? 0} 个账号（其中锁推 {expResult.protectedCount ?? 0} 个），已保存到：
                <span style={{ wordBreak: 'break-all' }}>{expResult.path}</span>
              </div>
            ) : expResult.canceled ? (
              <div className="hint">已取消导出</div>
            ) : (
              <div className="hint" style={{ color: 'var(--orange)' }}>
                {expResult.message}
              </div>
            )
          ) : null}

          {expLogs.length > 0 ? (
            <div className="log-box" style={{ maxHeight: 180, marginTop: 12 }}>
              {expLogs
                .slice()
                .reverse()
                .map((l, i) => (
                  <div key={i} className={`log-line ${l.level}`}>
                    <span className="t">{formatClock(l.t)}</span>
                    <span className="m">{l.msg}</span>
                  </div>
                ))}
            </div>
          ) : null}

          <div className="hint">
            抓取与限速策略与下载任务一致；锁推（受保护）目标会自动尝试 Cookie 池中有权限的账号。
          </div>
        </div>
      </div>
    </div>
  )
}

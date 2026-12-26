/** Live：X（推特）直播视频下载（HLS 分片流），复用任务系统的队列 / 进度 / 失败重试机制 */
import { useMemo, useState } from 'react'
import { classifyLiveInput, liveSourceLabel, normalizeUserHandle } from '@shared/live'
import { useApp } from '@renderer/lib/store'
import TaskCard from '@renderer/components/TaskCard'
import { EmptyState, Segmented } from '@renderer/components/ui'
import { TaskDetail } from '@renderer/pages/Tasks'

export default function Live(): JSX.Element {
  const tasks = useApp((s) => s.tasks)
  const settings = useApp((s) => s.settings)
  const pushToast = useApp((s) => s.pushToast)

  const [sources, setSources] = useState('')
  const [quality, setQuality] = useState(0)
  const [creating, setCreating] = useState(false)
  const [scanStatus, setScanStatus] = useState('')
  const [detailId, setDetailId] = useState<string | null>(null)

  /* 逐行识别输入：直播源 / 账号（@用户名，下载时自动扫描其全部直播）/ 无法识别 */
  const { valid, users, invalid } = useMemo(() => {
    const validList: string[] = []
    const userList: string[] = []
    const invalidList: string[] = []
    const seen = new Set<string>()
    for (const line of sources.split(/\r?\n/)) {
      const s = line.trim()
      if (!s) continue
      const kind = classifyLiveInput(s)
      if (kind === 'source') {
        const key = s.toLowerCase()
        if (!seen.has(key)) {
          seen.add(key)
          validList.push(s)
        }
      } else if (kind === 'user') {
        const handle = normalizeUserHandle(s) || s
        const key = `@${handle.toLowerCase()}`
        if (!seen.has(key)) {
          seen.add(key)
          userList.push(handle)
        }
      } else {
        invalidList.push(s)
      }
    }
    return { valid: validList, users: userList, invalid: invalidList }
  }, [sources])

  const liveTasks = useMemo(() => tasks.filter((t) => t.options.mode === 'live'), [tasks])
  const detail = tasks.find((t) => t.id === detailId) || null

  const act = (fn: 'pause' | 'resume' | 'cancel' | 'remove', id: string): void => {
    void window.api.tasks[fn](id)
  }

  /** 创建直播任务：先扫描账号类输入（自动展开其全部直播），再与链接类合并创建 */
  const create = async (): Promise<void> => {
    if (!settings) return
    if (valid.length === 0 && users.length === 0) {
      pushToast('请粘贴至少一个直播链接或 @账号', 'warn')
      return
    }
    setCreating(true)
    try {
      const finalSources = [...valid]
      for (const handle of users) {
        setScanStatus(`正在扫描 @${handle} 的直播…`)
        const res = await window.api.live.scanUser(handle)
        if (!res.ok) {
          pushToast(`扫描 @${handle} 失败：${res.message || '未知错误'}`, 'warn')
          continue
        }
        const found = res.broadcasts || []
        if (found.length === 0) {
          pushToast(`@${res.screenName} 未找到直播（已扫描 ${res.scannedTweets || 0} 条推文）`, 'warn')
          continue
        }
        pushToast(
          `@${res.screenName}：找到 ${found.length} 个直播（已扫描 ${res.scannedTweets || 0} 条推文）`,
          'success'
        )
        finalSources.push(...found.map((b) => b.url))
      }
      const uniqueSources = Array.from(new Set(finalSources))
      if (uniqueSources.length === 0) {
        pushToast('没有可下载的直播，请检查链接或账号', 'warn')
        return
      }
      await window.api.tasks.create(uniqueSources, {
        mode: 'live',
        imageQuality: settings.imageQuality,
        videoQuality: settings.videoQuality,
        includeRetweets: false,
        maxTweetsPerUser: 0,
        liveQualityHeight: quality
      })
      setSources('')
      pushToast(`已创建 ${uniqueSources.length} 个直播下载任务，可在「任务」页统一查看`, 'success')
    } catch (err) {
      pushToast(`创建失败：${(err as Error).message}`, 'error')
    } finally {
      setScanStatus('')
      setCreating(false)
    }
  }

  const totalCount = valid.length + users.length

  return (
    <div className="page">
      <div style={{ marginTop: 20 }}>
        <div className="page-title" style={{ margin: 0 }}>
          Live
        </div>
        <div className="page-sub" style={{ marginBottom: 0 }}>
          X（推特）直播视频下载 · 支持 @账号自动获取其全部直播 · 结束后自动合并为 MP4
        </div>
      </div>

      <div className="mt-24">
        <div className="card settings-card">
          <h3>开始直播下载</h3>
          <textarea
            className="text-area"
            rows={5}
            placeholder={
              '@用户名（自动获取其全部直播）\nhttps://x.com/i/broadcasts/1yoKMoVeRqMxR\nhttps://x.com/用户名/status/1234567890123456789\nhttps://example.com/live/stream.m3u8'
            }
            value={sources}
            onChange={(e) => setSources(e.target.value)}
          />
          <div className="flex items-center justify-between mt-8">
            <div className="hint" style={{ marginTop: 0 }}>
              已识别 <b style={{ color: 'var(--green)' }}>{valid.length}</b> 个直播源
              {users.length > 0 ? (
                <>
                  {' · '}
                  <b>{users.length}</b> 个账号（下载时自动扫描其全部直播）
                </>
              ) : null}
              {invalid.length > 0 ? (
                <span style={{ color: 'var(--orange)' }}>，{invalid.length} 行无法识别（将忽略）</span>
              ) : null}
            </div>
            {totalCount > 0 ? (
              <div className="flex gap-8" style={{ flexWrap: 'wrap' }}>
                {users.slice(0, 3).map((u) => (
                  <span key={`u-${u}`} className="chip gray">
                    @{u}
                  </span>
                ))}
                {valid.slice(0, 6).map((s) => (
                  <span key={s} className="chip blue">
                    {liveSourceLabel(s)}
                  </span>
                ))}
                {totalCount > 9 ? <span className="chip gray">+{totalCount - 9}</span> : null}
              </div>
            ) : null}
          </div>

          <div className="setting-row">
            <div>
              <div className="label">清晰度</div>
              <div className="desc">按直播提供的清晰度档就近匹配，不存在时回退最高可用</div>
            </div>
            <Segmented<number>
              value={quality}
              onChange={setQuality}
              options={[
                { value: 0, label: '最佳' },
                { value: 1080, label: '1080p' },
                { value: 720, label: '720p' },
                { value: 480, label: '480p' }
              ]}
            />
          </div>

          <div className="hint">
            支持 @账号（自动扫描其推文历史，展开全部直播）、x.com/i/broadcasts/xxx 直播链接、直播推文链接与 .m3u8
            直链（每行一个）。直播进行中任务会持续接收分片，结束后自动合并为 MP4
            保存；暂停 / 取消不会丢失进度，继续任务自动续传；下载失败可在任务详情中「重试失败项」补下（已下载部分不会重复下载）。
            保存位置与命名模板跟随「设置」页配置。
          </div>

          <div className="mt-24">
            <button
              className="btn primary large focusable"
              disabled={creating || totalCount === 0}
              onClick={() => void create()}
            >
              {creating
                ? scanStatus || '创建中…'
                : `开始下载${totalCount > 0 ? `（${totalCount} 项）` : ''}`}
            </button>
          </div>
        </div>
      </div>

      <div className="mt-24">
        <div className="field-label">直播任务（{liveTasks.length}）</div>
        {liveTasks.length === 0 ? (
          <EmptyState
            icon="🔴"
            title="还没有直播任务"
            desc="粘贴直播链接或 @账号，创建第一个直播下载任务"
          />
        ) : (
          <div className="task-grid">
            {liveTasks.map((t) => (
              <TaskCard
                key={t.id}
                task={t}
                onOpen={(task) => setDetailId(task.id)}
                onPause={(id) => act('pause', id)}
                onResume={(id) => act('resume', id)}
                onCancel={(id) => act('cancel', id)}
                onRemove={(id) => act('remove', id)}
              />
            ))}
          </div>
        )}
      </div>

      {detail ? (
        <TaskDetail
          task={detail}
          onClose={() => setDetailId(null)}
          onPause={() => act('pause', detail.id)}
          onResume={() => act('resume', detail.id)}
        />
      ) : null}
    </div>
  )
}

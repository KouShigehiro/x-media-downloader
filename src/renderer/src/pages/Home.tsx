import { useEffect, useMemo, useState } from 'react'
import { LatencyResult, LibraryItem, TaskInfo } from '@shared/types'
import { useApp } from '@renderer/lib/store'
import { taskFraction } from '@renderer/components/TaskCard'
import MediaCard from '@renderer/components/MediaCard'
import PreviewModal from '@renderer/components/PreviewModal'
import { ProgressBar, StatusChip, EmptyState } from '@renderer/components/ui'
import { formatBytes, formatSpeed } from '@renderer/lib/format'

export default function Home(): JSX.Element {
  const tasks = useApp((s) => s.tasks)
  const cookie = useApp((s) => s.cookie)
  const setTab = useApp((s) => s.setTab)
  const libraryVersion = useApp((s) => s.libraryVersion)

  const [recent, setRecent] = useState<LibraryItem[]>([])
  const [preview, setPreview] = useState<LibraryItem | null>(null)
  const [latency, setLatency] = useState<LatencyResult | null>(null)

  useEffect(() => {
    let alive = true
    window.api.net.ping().then((r) => {
      if (alive) setLatency(r)
    })
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    let alive = true
    window.api.library.list(24).then((items) => {
      if (alive) setRecent(items)
    })
    return () => {
      alive = false
    }
  }, [libraryVersion, tasks])

  const stats = useMemo(() => {
    const totalDownloaded = tasks.reduce((n, t) => n + t.progress.downloaded, 0)
    const totalBytes = tasks.reduce((n, t) => n + t.progress.bytesDownloaded, 0)
    const active = tasks.filter((t) => ['running', 'pending', 'paused'].includes(t.status)).length
    return { totalDownloaded, totalBytes, active }
  }, [tasks])

  const activeTasks = useMemo(
    () => tasks.filter((t) => ['running', 'pending', 'paused'].includes(t.status)).slice(0, 12),
    [tasks]
  )
  const recentTasks = useMemo(() => tasks.slice(0, 12), [tasks])

  return (
    <div className="page">
      <div className="hero fade-in">
        <div>
          <h1>媒体下载器</h1>
          <div className="hero-sub">
            批量下载 X（推特）用户的图片与视频。界面时保持克制，任务运行时保持安静——就像在客厅里浏览 Apple TV。
          </div>
          <div className="flex items-center gap-12 mt-16">
            {cookie.hasCookie ? (
              <span className="chip green">
                <span className="dot" />
                账号 {cookie.name ? `@${cookie.name}` : '已配置'}
              </span>
            ) : (
              <span className="chip red">
                <span className="dot" />
                未配置 Cookie
              </span>
            )}
            <span className="chip gray">
              <span className="dot" />
              进行中任务 {stats.active}
            </span>
            <span
              className={`chip ${
                latency
                  ? latency.ok
                    ? latency.avgMs < 300
                      ? 'green'
                      : latency.avgMs < 800
                        ? 'orange'
                        : 'red'
                    : 'red'
                  : 'gray'
              }`}
              title={
                latency?.ok
                  ? `请求往返延迟（最低 ${latency.minMs} ms），用于辅助判断接口连通性；详细检测见设置页`
                  : '网络延迟检测'
              }
            >
              <span className="dot" />
              {latency ? (latency.ok ? `网络延迟 ${latency.avgMs} ms` : '网络检测失败') : '网络检测中…'}
            </span>
          </div>
        </div>
        <div className="hero-right">
          <div className="stat-block">
            <div className="num">{stats.totalDownloaded}</div>
            <div className="lab">已下载媒体</div>
          </div>
          <div className="stat-block">
            <div className="num">{formatBytes(stats.totalBytes)}</div>
            <div className="lab">累计流量</div>
          </div>
        </div>
      </div>

      {!cookie.hasCookie ? (
        <div className="card fade-in" style={{ padding: '22px 28px', marginBottom: 34 }}>
          <div className="flex items-center justify-between gap-16">
            <div>
              <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 4 }}>第一步：配置账号 Cookie</div>
              <div className="dim" style={{ fontSize: 13.5 }}>
                下载依赖已登录的 X 账号。在浏览器中登录 X 后复制 Cookie 字符串，粘贴到设置页即可开始使用。
              </div>
            </div>
            <button className="btn primary focusable" onClick={() => setTab('settings')}>
              去配置
            </button>
          </div>
        </div>
      ) : null}

      <div className="shelf-section">
        <div className="shelf-header">
          <div className="shelf-title">进行中的任务</div>
          {activeTasks.length > 0 ? (
            <button className="shelf-more focusable" onClick={() => setTab('tasks')}>
              查看全部
            </button>
          ) : null}
        </div>
        {activeTasks.length === 0 ? (
          <div className="shelf">
            <div className="card mini-card" style={{ width: 420 }}>
              <div style={{ fontWeight: 700, marginBottom: 6 }}>暂无进行中的任务</div>
              <div className="dim" style={{ fontSize: 13 }}>
                前往「新建任务」输入用户名，即可批量开始下载。
              </div>
            </div>
          </div>
        ) : (
          <div className="shelf">
            {activeTasks.map((t) => (
              <MiniTaskCard key={t.id} task={t} onClick={() => setTab('tasks')} />
            ))}
          </div>
        )}
      </div>

      <div className="shelf-section">
        <div className="shelf-header">
          <div className="shelf-title">最近下载</div>
          {recent.length > 0 ? (
            <button className="shelf-more focusable" onClick={() => setTab('library')}>
              媒体库
            </button>
          ) : null}
        </div>
        {recent.length === 0 ? (
          <div className="shelf">
            <EmptyState icon="🖼" title="还没有已下载的媒体" desc="下载完成的图片与视频会出现在这里" />
          </div>
        ) : (
          <div className="shelf">
            {recent.map((item) => (
              <div key={item.path} style={{ width: 292, flexShrink: 0 }}>
                <MediaCard item={item} onOpen={setPreview} />
              </div>
            ))}
          </div>
        )}
      </div>

      {recentTasks.length > 0 ? (
        <div className="shelf-section">
          <div className="shelf-header">
            <div className="shelf-title">任务历史</div>
            <button className="shelf-more focusable" onClick={() => setTab('tasks')}>
              管理
            </button>
          </div>
          <div className="shelf">
            {recentTasks.map((t) => (
              <MiniTaskCard key={t.id} task={t} onClick={() => setTab('tasks')} />
            ))}
          </div>
        </div>
      ) : null}

      {preview ? <PreviewModal item={preview} onClose={() => setPreview(null)} /> : null}
    </div>
  )
}

function MiniTaskCard({ task, onClick }: { task: TaskInfo; onClick: () => void }): JSX.Element {
  const frac = taskFraction(task)
  return (
    <button className="card-btn mini-card focusable card-fit" onClick={onClick}>
      <div className="user">@{task.usernames[0]}</div>
      <ProgressBar value={frac} green={task.status === 'completed'} />
      <div className="sub">
        <StatusChip status={task.status} />
        <span>
          {task.progress.downloaded} / {Math.max(task.progress.mediaFound, task.progress.downloaded)} 项
        </span>
        {task.status === 'running' ? <span>{formatSpeed(task.progress.speedBps)}</span> : null}
      </div>
    </button>
  )
}

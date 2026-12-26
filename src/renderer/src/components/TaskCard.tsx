import { TaskInfo } from '@shared/types'
import { liveSourceLabel } from '@shared/live'
import { ProgressRing, StatusChip } from './ui'
import { formatBytes, formatSpeed, timeAgo } from '@renderer/lib/format'

interface Props {
  task: TaskInfo
  onOpen: (task: TaskInfo) => void
  onPause: (id: string) => void
  onResume: (id: string) => void
  onCancel: (id: string) => void
  onRemove: (id: string) => void
}

export function taskFraction(task: TaskInfo): number {
  if (task.status === 'completed') return 1
  const done = task.progress.downloaded + task.progress.skipped + task.progress.failed
  const total = Math.max(task.progress.mediaFound, done, 1)
  return Math.min(0.99, done / total)
}

export default function TaskCard({ task, onOpen, onPause, onResume, onCancel, onRemove }: Props): JSX.Element {
  const p = task.progress
  const frac = taskFraction(task)
  const isArchive = task.options.mode === 'archive'
  const isLive = task.options.mode === 'live'
  const canPause = task.status === 'running' || task.status === 'pending'
  const canResume = task.status === 'paused' || task.status === 'failed' || task.status === 'canceled'

  const stop = (fn: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation()
    fn()
  }

  return (
    <div className="card task-card focusable" role="button" tabIndex={0} onClick={() => onOpen(task)}>
      <div className="row1">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
          <ProgressRing value={frac} size={54} stroke={5}>
            {Math.round(frac * 100)}
          </ProgressRing>
          <div style={{ minWidth: 0 }}>
            <div className="user">
              {isLive ? `Live · ${p.currentUser || liveSourceLabel(task.usernames[0])}` : `@${task.usernames[0]}`}
            </div>
            <div className="faint" style={{ fontSize: 12, marginTop: 2 }}>
              {task.createdAt ? timeAgo(task.createdAt) : ''} 创建 ·{' '}
              {isArchive
                ? `日期分段 ${p.segmentsDone}/${Math.max(p.segmentsTotal, 1)} 段${p.effectiveStart ? ` · 自 ${p.effectiveStart}` : ''}`
                : isLive
                  ? '直播下载 · 自动接收分片直到直播结束'
                  : `上限 ${task.options.maxTweetsPerUser === 0 ? '不限' : task.options.maxTweetsPerUser} 条`}
            </div>
          </div>
        </div>
        <StatusChip status={task.status} />
      </div>

      <div className="stats">
        <span>
          已下载 <b>{p.downloaded}</b>
        </span>
        <span>
          跳过 <b>{p.skipped}</b>
        </span>
        <span>
          失败 <b>{p.failed}</b>
        </span>
        <span>
          流量 <b>{formatBytes(p.bytesDownloaded)}</b>
        </span>
        {task.status === 'running' ? (
          <span>
            速度 <b style={{ color: 'var(--green)' }}>{formatSpeed(p.speedBps)}</b>
          </span>
        ) : null}
      </div>

      {p.currentUser && task.status === 'running' ? (
        <div className="faint" style={{ fontSize: 12, marginTop: -4 }}>
          {isLive
            ? `正在下载直播流 ${p.currentUser} · 已接收 ${formatBytes(p.bytesDownloaded)}`
            : `正在处理 @${p.currentUser} · 已扫描 ${p.scannedTweets} 条推文 · 发现媒体 ${p.mediaFound}`}
          {isArchive && p.currentRange ? ` · 当前分段 ${p.currentRange}` : ''}
        </div>
      ) : null}

      <div className="actions" onClick={(e) => e.stopPropagation()}>
        {canPause ? (
          <button className="btn mini focusable" onClick={stop(() => onPause(task.id))}>
            暂停
          </button>
        ) : null}
        {canResume ? (
          <button className="btn mini primary focusable" onClick={stop(() => onResume(task.id))}>
            继续
          </button>
        ) : null}
        {task.status === 'running' || task.status === 'pending' || task.status === 'paused' ? (
          <button className="btn mini danger focusable" onClick={stop(() => onCancel(task.id))}>
            取消
          </button>
        ) : (
          <button className="btn mini danger focusable" onClick={stop(() => onRemove(task.id))}>
            删除
          </button>
        )}
      </div>
    </div>
  )
}

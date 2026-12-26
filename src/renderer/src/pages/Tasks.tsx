import { useMemo, useState } from 'react'
import { SEGMENT_STEP_LABELS, TaskInfo } from '@shared/types'
import { liveSourceLabel } from '@shared/live'
import { useApp } from '@renderer/lib/store'
import TaskCard, { taskFraction } from '@renderer/components/TaskCard'
import Modal from '@renderer/components/Modal'
import { EmptyState, ProgressBar, StatusChip } from '@renderer/components/ui'
import { formatBytes, formatClock, formatSpeed, formatTime } from '@renderer/lib/format'

type Filter = 'all' | 'active' | 'waiting' | 'done'

export default function Tasks(): JSX.Element {
  const tasks = useApp((s) => s.tasks)
  const pushToast = useApp((s) => s.pushToast)
  const [filter, setFilter] = useState<Filter>('all')
  const [detailId, setDetailId] = useState<string | null>(null)

  const filtered = useMemo(() => {
    if (filter === 'all') return tasks
    if (filter === 'waiting') return tasks.filter((t) => t.status === 'pending')
    if (filter === 'active') return tasks.filter((t) => ['running', 'pending', 'paused'].includes(t.status))
    return tasks.filter((t) => ['completed', 'failed', 'canceled'].includes(t.status))
  }, [tasks, filter])

  const detail = tasks.find((t) => t.id === detailId) || null

  const act = (fn: 'pause' | 'resume' | 'cancel' | 'remove', id: string): void => {
    void window.api.tasks[fn](id)
  }

  /** 批量继续所有已暂停 / 失败 / 已取消的任务 */
  const resumeAll = async (): Promise<void> => {
    const n = await window.api.tasks.resumeAll()
    pushToast(n > 0 ? `已继续 ${n} 个任务` : '没有可继续的任务', n > 0 ? 'success' : 'warn')
  }

  /** 批量暂停所有运行中 / 等待中的任务 */
  const pauseAll = async (): Promise<void> => {
    const n = await window.api.tasks.pauseAll()
    pushToast(n > 0 ? `已暂停 ${n} 个任务` : '没有可暂停的任务', n > 0 ? 'success' : 'warn')
  }

  return (
    <div className="page">
      <div className="flex items-center justify-between" style={{ marginTop: 20 }}>
        <div>
          <div className="page-title" style={{ margin: 0 }}>
            任务
          </div>
          <div className="page-sub" style={{ marginBottom: 0 }}>
            共 {tasks.length} 个任务 · 任务串行执行以降低风控风险
          </div>
        </div>
        <div className="flex items-center gap-12">
          <div className="segmented">
            {(
              [
                ['all', '全部'],
                ['active', '进行中'],
                ['waiting', '等待中'],
                ['done', '已结束']
              ] as Array<[Filter, string]>
            ).map(([k, label]) => (
              <button
                key={k}
                className={`seg-item focusable ${filter === k ? 'on' : ''}`}
                onClick={() => setFilter(k)}
              >
                {label}
              </button>
            ))}
          </div>
          <button className="btn focusable" onClick={() => void window.api.tasks.clearFinished()}>
            清除已结束
          </button>
          <button className="btn focusable" onClick={() => void resumeAll()}>
            批量继续
          </button>
          <button className="btn focusable" onClick={() => void pauseAll()}>
            一键暂停
          </button>
        </div>
      </div>

      <div className="mt-24">
        {filtered.length === 0 ? (
          <EmptyState
            icon="📡"
            title={filter === 'all' ? '还没有任务' : '没有符合条件的任务'}
            desc="前往「新建任务」批量添加要下载的用户"
          />
        ) : (
          <div className="task-grid">
            {filtered.map((t) => (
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

export function TaskDetail({
  task,
  onClose,
  onPause,
  onResume
}: {
  task: TaskInfo
  onClose: () => void
  onPause: () => void
  onResume: () => void
}): JSX.Element {
  const pushToast = useApp((s) => s.pushToast)
  const [retrying, setRetrying] = useState(false)
  const p = task.progress
  const frac = taskFraction(task)
  const canPause = task.status === 'running' || task.status === 'pending'
  const canResume = ['paused', 'failed', 'canceled'].includes(task.status)
  const retryCount = task.failedItems?.length || 0

  /** 重试失败项：仅重新下载失败项，已成功/已跳过的项不重复处理 */
  const doRetry = async (): Promise<void> => {
    setRetrying(true)
    try {
      const res = await window.api.tasks.retryFailed(task.id)
      if (res.ok) pushToast(`已开始重试 ${res.total ?? retryCount} 个失败项`, 'success')
      else pushToast(res.message || '重试失败', 'warn')
    } catch (err) {
      pushToast(`重试失败：${(err as Error).message}`, 'error')
    } finally {
      setRetrying(false)
    }
  }

  return (
    <Modal
      title={`任务详情 · ${
        task.options.mode === 'live'
          ? `Live · ${p.currentUser || liveSourceLabel(task.usernames[0])}`
          : `@${task.usernames[0]}`
      }`}
      onClose={onClose}
      width={980}
    >
      <div className="flex items-center justify-between mb-16">
        <StatusChip status={task.status} />
        <div className="faint" style={{ fontSize: 12.5 }}>
          创建于 {formatTime(task.createdAt)} · 更新于 {formatTime(task.updatedAt)}
        </div>
      </div>

      <div className="stat-grid">
        <div className="stat-block">
          <div className="num">{p.downloaded}</div>
          <div className="lab">已下载</div>
        </div>
        <div className="stat-block">
          <div className="num">{p.skipped}</div>
          <div className="lab">跳过</div>
        </div>
        <div className="stat-block">
          <div className="num">{p.failed}</div>
          <div className="lab">失败</div>
        </div>
        {task.options.mode !== 'live' ? (
          <>
            <div className="stat-block">
              <div className="num">{p.mediaFound}</div>
              <div className="lab">发现媒体</div>
            </div>
            <div className="stat-block">
              <div className="num">{p.scannedTweets}</div>
              <div className="lab">扫描推文</div>
            </div>
          </>
        ) : null}
        {task.options.mode === 'archive' ? (
          <div className="stat-block">
            <div className="num">
              {p.segmentsDone}/{Math.max(p.segmentsTotal, 1)}
            </div>
            <div className="lab">日期分段</div>
          </div>
        ) : null}
        <div className="stat-block">
          <div className="num">{formatBytes(p.bytesDownloaded)}</div>
          <div className="lab">已下载流量</div>
        </div>
        {task.status === 'running' ? (
          <div className="stat-block">
            <div className="num" style={{ color: 'var(--green)' }}>
              {formatSpeed(p.speedBps)}
            </div>
            <div className="lab">当前速度</div>
          </div>
        ) : null}
      </div>

      {task.options.mode === 'archive' ? (
        <div className="faint" style={{ fontSize: 12.5, marginTop: -8, marginBottom: 16 }}>
          模式：全部历史·日期分段下载 · 步进 {SEGMENT_STEP_LABELS[task.options.segmentStep || 'month']}
          {p.effectiveStart ? ` · 开始日期 ${p.effectiveStart}` : ''}
          {task.options.endDate ? ` · 结束日期 ${task.options.endDate}` : ''}
          {p.currentRange ? ` · 当前分段 ${p.currentRange}` : ''}
        </div>
      ) : task.options.mode === 'live' ? (
        <div className="faint" style={{ fontSize: 12.5, marginTop: -8, marginBottom: 16 }}>
          模式：Live 直播下载 · 清晰度{' '}
          {task.options.liveQualityHeight ? `${task.options.liveQualityHeight}p` : '最佳'} · 直播进行中会持续接收分片，暂停后继续自动续传
        </div>
      ) : null}

      <div style={{ marginBottom: 20 }}>
        <ProgressBar value={frac} green={task.status === 'completed'} />
      </div>

      {task.error ? (
        <div className="chip red mb-16" style={{ borderRadius: 12, padding: '10px 14px', width: '100%' }}>
          <span className="dot" />
          {task.error}
        </div>
      ) : null}

      <div className="field-label">运行日志（最近 {task.logs.length} 条）</div>
      <div className="log-box">
        {task.logs
          .slice()
          .reverse()
          .map((l, i) => (
            <div key={i} className={`log-line ${l.level}`}>
              <span className="t">{formatClock(l.t)}</span>
              <span className="m">{l.msg}</span>
            </div>
          ))}
        {task.logs.length === 0 ? <div className="log-line info">暂无日志</div> : null}
      </div>

      <div className="flex items-center justify-between mt-24 gap-16">
        <button className="btn focusable" onClick={() => void window.api.library.openFolder()}>
          打开下载目录
        </button>
        <div className="flex gap-8">
          {retryCount > 0 ? (
            <button
              className="btn focusable"
              disabled={retrying}
              title={
                canPause
                  ? '任务正在运行：请先暂停任务，再重试失败项'
                  : '仅重新下载失败项，已成功 / 已跳过的项不会重复处理'
              }
              onClick={() => void doRetry()}
            >
              {retrying ? '启动中…' : `重试失败项（${retryCount}）`}
            </button>
          ) : null}
          {canPause ? (
            <button className="btn focusable" onClick={onPause}>
              暂停
            </button>
          ) : null}
          {canResume ? (
            <button className="btn primary focusable" onClick={onResume}>
              继续任务
            </button>
          ) : null}
        </div>
      </div>
    </Modal>
  )
}

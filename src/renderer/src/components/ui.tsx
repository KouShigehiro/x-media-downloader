import { ReactNode } from 'react'

/* ---------- 分段控件 ---------- */
interface SegOption<T extends string | number> {
  value: T
  label: string
  title?: string
}

export function Segmented<T extends string | number>({
  options,
  value,
  onChange,
  primary = true
}: {
  options: Array<SegOption<T>>
  value: T
  onChange: (v: T) => void
  primary?: boolean
}): JSX.Element {
  return (
    <div className="segmented">
      {options.map((o) => (
        <button
          key={String(o.value)}
          className={`seg-item focusable ${o.value === value ? 'on' : ''} ${primary ? 'primary' : ''}`}
          title={o.title}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/* ---------- 开关 ---------- */
export function Switch({
  checked,
  onChange,
  label
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label?: string
}): JSX.Element {
  return (
    <button
      className={`switch focusable ${checked ? 'on' : ''}`}
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
    />
  )
}

/* ---------- 进度条 ---------- */
export function ProgressBar({ value, green = false }: { value: number; green?: boolean }): JSX.Element {
  const pct = Math.max(0, Math.min(100, value * 100))
  return (
    <div className="progress-track">
      <div className={`progress-fill ${green ? 'green' : ''}`} style={{ width: `${pct}%` }} />
    </div>
  )
}

/* ---------- 进度环 ---------- */
export function ProgressRing({
  value,
  size = 62,
  stroke = 6,
  children
}: {
  value: number
  size?: number
  stroke?: number
  children?: ReactNode
}): JSX.Element {
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  const pct = Math.max(0, Math.min(1, value))
  return (
    <div style={{ position: 'relative', width: size, height: size, flexShrink: 0 }}>
      <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(255,255,255,0.1)" strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="url(#ringGrad)"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - pct)}
          style={{ transition: 'stroke-dashoffset 0.6s cubic-bezier(0.22,1,0.36,1)' }}
        />
        <defs>
          <linearGradient id="ringGrad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#59a7ff" />
            <stop offset="100%" stopColor="#0a84ff" />
          </linearGradient>
        </defs>
      </svg>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 12,
          fontWeight: 700,
          fontVariantNumeric: 'tabular-nums'
        }}
      >
        {children}
      </div>
    </div>
  )
}

/* ---------- 状态徽章 ---------- */
const STATUS_MAP: Record<string, { text: string; cls: string }> = {
  pending: { text: '等待中', cls: 'gray' },
  running: { text: '下载中', cls: 'blue' },
  paused: { text: '已暂停', cls: 'orange' },
  completed: { text: '已完成', cls: 'green' },
  failed: { text: '失败', cls: 'red' },
  canceled: { text: '已取消', cls: 'gray' }
}

export function StatusChip({ status }: { status: string }): JSX.Element {
  const m = STATUS_MAP[status] || { text: status, cls: 'gray' }
  return (
    <span className={`chip ${m.cls}`}>
      <span className="dot" />
      {m.text}
    </span>
  )
}

/* ---------- 空状态 ---------- */
export function EmptyState({
  icon = '🗂',
  title,
  desc
}: {
  icon?: string
  title: string
  desc?: string
}): JSX.Element {
  return (
    <div className="empty fade-in">
      <div className="icon">{icon}</div>
      <div className="title">{title}</div>
      {desc ? <div>{desc}</div> : null}
    </div>
  )
}

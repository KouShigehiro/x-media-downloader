/** tvOS 风格焦点引擎：方向键空间导航 + 焦点管理 */
import { useEffect } from 'react'
import type { RefObject } from 'react'

type Dir = 'left' | 'right' | 'up' | 'down'

function isTypingTarget(el: Element | null): boolean {
  if (!el) return false
  const tag = el.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return (el as HTMLElement).isContentEditable
}

function visibleFocusables(root: HTMLElement): HTMLElement[] {
  const list = Array.from(root.querySelectorAll<HTMLElement>('.focusable'))
  return list.filter((el) => {
    if (el.closest('[data-focus-skip]')) return false
    const r = el.getBoundingClientRect()
    return r.width > 1 && r.height > 1
  })
}

function moveFocus(dir: Dir, root: HTMLElement): void {
  const focusables = visibleFocusables(root)
  if (focusables.length === 0) return
  const active = document.activeElement as HTMLElement | null
  const current = active && focusables.includes(active) ? active : null

  if (!current) {
    const first = focusables[0]
    first.focus()
    return
  }

  const cr = current.getBoundingClientRect()
  const cx = cr.left + cr.width / 2
  const cy = cr.top + cr.height / 2

  let best: HTMLElement | null = null
  let bestScore = Number.POSITIVE_INFINITY

  for (const el of focusables) {
    if (el === current) continue
    const r = el.getBoundingClientRect()
    const x = r.left + r.width / 2
    const y = r.top + r.height / 2
    const dx = x - cx
    const dy = y - cy

    let primary = 0
    let secondary = 0
    if (dir === 'left') {
      if (dx > -6) continue
      primary = -dx
      secondary = Math.abs(dy)
    } else if (dir === 'right') {
      if (dx < 6) continue
      primary = dx
      secondary = Math.abs(dy)
    } else if (dir === 'up') {
      if (dy > -6) continue
      primary = -dy
      secondary = Math.abs(dx)
    } else {
      if (dy < 6) continue
      primary = dy
      secondary = Math.abs(dx)
    }

    // 同行 / 同列元素优先（几何重叠判断）
    let crossPenalty = 3
    if (dir === 'left' || dir === 'right') {
      const overlap = Math.min(cr.bottom, r.bottom) - Math.max(cr.top, r.top)
      if (overlap > Math.min(cr.height, r.height) * 0.55) crossPenalty = 0.18
    } else {
      const overlap = Math.min(cr.right, r.right) - Math.max(cr.left, r.left)
      if (overlap > Math.min(cr.width, r.width) * 0.55) crossPenalty = 0.18
    }

    const score = primary + secondary * crossPenalty
    if (score < bestScore) {
      bestScore = score
      best = el
    }
  }

  if (best) {
    best.focus({ preventScroll: false })
    best.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
  }
}

/** 在指定容器内启用方向键焦点导航 */
export function useFocusEngine(container: RefObject<HTMLElement | null>, deps: unknown[] = []): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      const root = container.current
      if (!root) return
      const key = e.key
      const dirMap: Record<string, Dir> = {
        ArrowLeft: 'left',
        ArrowRight: 'right',
        ArrowUp: 'up',
        ArrowDown: 'down'
      }
      const dir = dirMap[key]
      if (!dir) return
      if (isTypingTarget(e.target as Element)) return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      // 拦截方向键滚动，交由焦点引擎处理
      e.preventDefault()
      moveFocus(dir, root)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
}

/** 把焦点移到当前页面第一个可聚焦元素 */
export function focusFirst(container: HTMLElement | null): void {
  if (!container) return
  const list = visibleFocusables(container)
  list[0]?.focus()
}

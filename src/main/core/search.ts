/**
 * 高级搜索时间线（SearchTimeline）：
 * 按日期分段抓取用户全部历史推文，突破 UserMedia 时间线可回溯条数的限制。
 * 参考蓝鸟猎手「日期分段下载」：from:用户 since:开始 until:结束，每段独立翻页。
 */
import { ImageQuality, SegmentStep, VideoQuality } from '../../shared/types'
import { graphql, GraphqlHooks } from './endpoints'
import { collectEntries, GQL_FEATURES, parseTweetResults, ParsedTweet } from './userMedia'

/** SearchTimeline 的字段开关（取值参考社区活跃项目 twscrape） */
const SEARCH_FIELD_TOGGLES: Record<string, boolean> = {
  withArticleRichContentState: true
}

export interface DateSegment {
  /** 段起点（含）YYYY-MM-DD */
  since: string
  /** 段终点（不含，X 搜索语义）YYYY-MM-DD */
  until: string
  /** 自适应拆分深度（0 为初始分段） */
  depth: number
}

/** 时间戳 -> YYYY-MM-DD（本地时区） */
export function toDateStr(ms: number): string {
  const d = new Date(ms)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** 解析 YYYY-MM-DD 为当天 00:00 的时间戳（本地时区） */
export function parseDateStr(s: string): number | null {
  const m = (s || '').trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  if (!m) return null
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return isNaN(d.getTime()) ? null : d.getTime()
}

const DAY_MS = 24 * 60 * 60 * 1000

/** 推进一步分段边界（月步进以开始日锚定，目标月不足时夹取月末，避免 1/31 溢出到 3 月） */
function nextBoundary(cursor: Date, step: SegmentStep): Date {
  const y = cursor.getFullYear()
  const m = cursor.getMonth()
  const d = cursor.getDate()
  if (step === 'day') return new Date(y, m, d + 1)
  if (step === 'week') return new Date(y, m, d + 7)
  const lastDayOfNextMonth = new Date(y, m + 2, 0).getDate()
  return new Date(y, m + 1, Math.min(d, lastDayOfNextMonth))
}

/**
 * 生成日期分段区间（步进粒度：1 天 / 7 天 / 1 月；相邻段共享边界日期：
 * since 为「含当天」、until 为「不含当天」，共享边界既无遗漏，重复部分由任务去重兜底）
 */
export function buildSegments(startMs: number, endMs: number, step: SegmentStep = 'month'): DateSegment[] {
  const segments: DateSegment[] = []
  if (!(startMs < endMs)) return segments
  let cursor = new Date(startMs)
  cursor = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate())
  const end = new Date(endMs)
  while (cursor.getTime() < end.getTime()) {
    const next = nextBoundary(cursor, step)
    const isLast = next.getTime() >= end.getTime()
    segments.push({
      since: toDateStr(cursor.getTime()),
      until: isLast ? toDateStr(end.getTime()) : toDateStr(next.getTime()),
      depth: 0
    })
    if (isLast) break
    cursor = next
  }
  return segments
}

/** 构造高级搜索查询语句（filter:media 只返回含图片/视频的推文，页数更少更高效） */
export function buildSegmentQuery(screenName: string, seg: DateSegment): string {
  return `from:${screenName} since:${seg.since} until:${seg.until} filter:media`
}

export interface SearchPageResult {
  tweets: ParsedTweet[]
  nextCursor: string | null
  scannedCount: number
}

/** 一页原始搜索结果（未解析媒体，供直播扫描等原始数据用途） */
export interface RawSearchPageResult {
  tweets: unknown[]
  nextCursor: string | null
  scannedCount: number
}

interface SearchResp {
  data?: {
    search_by_raw_query?: {
      search_timeline?: {
        timeline?: { instructions?: unknown[] }
      }
    }
  }
}

/** 拉取一页高级搜索结果 */
export async function fetchSearchPage(
  rawQuery: string,
  cursor: string | null,
  opts: { includeRetweets: boolean; imageQuality: ImageQuality; videoQuality: VideoQuality },
  hooks: GraphqlHooks = {}
): Promise<SearchPageResult> {
  const variables: Record<string, unknown> = {
    rawQuery,
    count: 40,
    querySource: 'typed_query',
    product: 'Latest'
  }
  if (cursor) variables.cursor = cursor

  const data = await graphql<SearchResp>(
    'SearchTimeline',
    variables,
    GQL_FEATURES,
    hooks,
    SEARCH_FIELD_TOGGLES
  )
  const instructions = data?.data?.search_by_raw_query?.search_timeline?.timeline?.instructions
  if (!instructions) {
    return { tweets: [], nextCursor: null, scannedCount: 0 }
  }
  const { tweets: rawTweets, cursor: nextCursor } = collectEntries(instructions)
  return { tweets: parseTweetResults(rawTweets, opts), nextCursor, scannedCount: rawTweets.length }
}

/**
 * 拉取一页高级搜索原始推文（不做媒体解析，无媒体推文也会保留）。
 * 供「扫描用户全部直播」等需要完整推文 JSON 的场景使用。
 */
export async function fetchRawSearchPage(
  rawQuery: string,
  cursor: string | null,
  hooks: GraphqlHooks = {}
): Promise<RawSearchPageResult> {
  const variables: Record<string, unknown> = {
    rawQuery,
    count: 40,
    querySource: 'typed_query',
    product: 'Latest'
  }
  if (cursor) variables.cursor = cursor

  const data = await graphql<SearchResp>(
    'SearchTimeline',
    variables,
    GQL_FEATURES,
    hooks,
    SEARCH_FIELD_TOGGLES
  )
  const instructions = data?.data?.search_by_raw_query?.search_timeline?.timeline?.instructions
  if (!instructions) {
    return { tweets: [], nextCursor: null, scannedCount: 0 }
  }
  const { tweets, cursor: nextCursor } = collectEntries(instructions)
  return { tweets, nextCursor, scannedCount: tweets.length }
}

/**
 * 判断一段是否被搜索窗口截断（需要二分补抓）：
 * 结果按时间倒序返回，若最旧一条（lastMs）仍明显晚于段起点，
 * 说明该段结果未翻到底，返回剩余区间 [since, lastMs]。
 */
export function shouldSplitSegment(seg: DateSegment, lastMs: number, maxDepth: number): boolean {
  if (!lastMs || seg.depth >= maxDepth) return false
  const sinceMs = parseDateStr(seg.since)
  const untilMs = parseDateStr(seg.until)
  if (sinceMs === null || untilMs === null) return false
  const remain = lastMs - sinceMs
  if (remain <= 2 * DAY_MS) return false
  return remain / Math.max(untilMs - sinceMs, DAY_MS) > 0.25
}

/** 将剩余区间 [since, lastMs] 二分拆为两个子段 */
export function splitSegment(seg: DateSegment, lastMs: number): [DateSegment, DateSegment] {
  const sinceMs = parseDateStr(seg.since) as number
  const midMs = sinceMs + Math.floor((lastMs - sinceMs) / 2)
  const depth = seg.depth + 1
  return [
    { since: toDateStr(sinceMs), until: toDateStr(midMs), depth },
    { since: toDateStr(midMs), until: toDateStr(lastMs), depth }
  ]
}

/** 推文 created_at（如 Wed Oct 10 20:19:24 +0000 2018）解析为时间戳 */
export function tweetTimeMs(createdAt: string | undefined): number {
  if (!createdAt) return 0
  const t = Date.parse(createdAt)
  return isNaN(t) ? 0 : t
}

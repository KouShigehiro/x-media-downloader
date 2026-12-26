/**
 * HLS（m3u8）流下载引擎：
 * - 支持 master playlist（多清晰度变体）与 media playlist（分片列表）
 * - 直播进行中自动轮询播放列表，接收新分片直到直播结束（#EXT-X-ENDLIST）
 * - 分片复用 downloadFile（并发、重试、.part 断点续传）；已下载分片保存在
 *   `{destPath}.parts` 目录，暂停 / 失败后重试自动续传
 * - 全部完成后按序合并为单个文件（init 段 + 分片）并清理临时目录
 */
import { createWriteStream, existsSync, mkdirSync, readdirSync, promises as fsp, statSync } from 'fs'
import { dirname, join } from 'path'
import { downloadFile, DownloadResult } from './downloader'
import { getHttpClient } from './xClient'
import { sleep } from './util'

export interface HlsVariant {
  bandwidth: number
  /** 分辨率高度（可能为 0，按带宽兜底） */
  height: number
  url: string
}

export interface HlsSegment {
  seq: number
  uri: string
}

export interface HlsMediaInfo {
  segments: HlsSegment[]
  /** fMP4 初始化段（#EXT-X-MAP），无则为 null */
  mapUri: string | null
  /** 是否包含 #EXT-X-ENDLIST（点播 / 直播已结束） */
  hasEndList: boolean
}

/** 解析 master playlist 中的清晰度变体 */
export function parseMasterPlaylist(text: string, baseUrl: string): HlsVariant[] {
  const variants: HlsVariant[] = []
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line.startsWith('#EXT-X-STREAM-INF')) continue
    const bandwidth = Number(line.match(/BANDWIDTH=(\d+)/)?.[1] || 0)
    const height = Number(line.match(/RESOLUTION=\d+x(\d+)/)?.[1] || 0)
    for (let j = i + 1; j < lines.length; j++) {
      const uri = lines[j].trim()
      if (!uri || uri.startsWith('#')) continue
      try {
        variants.push({ bandwidth, height, url: new URL(uri, baseUrl).toString() })
      } catch {
        /* 无效地址忽略 */
      }
      break
    }
  }
  return variants
}

/**
 * 选择清晰度变体：目标高度为 0 时取最高码率；
 * 否则取高度最接近目标（且不超过优先）的变体，无高度信息时回退最高码率。
 */
export function pickVariant(variants: HlsVariant[], targetHeight: number): HlsVariant | null {
  if (variants.length === 0) return null
  const sorted = [...variants].sort((a, b) => b.bandwidth - a.bandwidth)
  if (!targetHeight || targetHeight <= 0) return sorted[0]
  const withHeight = variants.filter((v) => v.height > 0)
  if (withHeight.length === 0) return sorted[0]
  const below = withHeight.filter((v) => v.height <= targetHeight)
  const pool = below.length > 0 ? below : withHeight
  return pool.reduce((best, v) => {
    const d = Math.abs(v.height - targetHeight) - Math.abs(best.height - targetHeight)
    return d < 0 || (d === 0 && v.bandwidth > best.bandwidth) ? v : best
  })
}

/** 解析 media playlist（分片列表 / 初始化段 / ENDLIST / 起始序号） */
export function parseMediaPlaylist(text: string): HlsMediaInfo {
  const segments: HlsSegment[] = []
  let mapUri: string | null = null
  let hasEndList = false
  let seq = 0
  let pendingExtinf = false
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      const n = Number(line.slice('#EXT-X-MEDIA-SEQUENCE:'.length))
      if (Number.isFinite(n)) seq = n
      continue
    }
    if (line.startsWith('#EXT-X-MAP:')) {
      const m = line.match(/URI="([^"]+)"/)
      if (m) mapUri = m[1]
      continue
    }
    if (line.startsWith('#EXT-X-ENDLIST')) {
      hasEndList = true
      continue
    }
    if (line.startsWith('#EXTINF')) {
      pendingExtinf = true
      continue
    }
    if (line.startsWith('#')) continue
    // 分片地址行
    if (pendingExtinf) {
      segments.push({ seq, uri: line })
      seq++
      pendingExtinf = false
    }
  }
  return { segments, mapUri, hasEndList }
}

export interface HlsDownloadInput {
  /** 媒体播放列表地址（可为 master 或 media playlist） */
  playlistUrl: string
  /** 最终输出文件路径（.mp4） */
  destPath: string
  skipExisting: boolean
  /** 目标清晰度（0 = 最佳） */
  qualityHeight: number
  maxRetries: number
  abortSignal?: AbortSignal
  /** 下载进度（增量字节） */
  onProgress?: (deltaBytes: number) => void
  onLog?: (level: 'info' | 'warn' | 'success', msg: string) => void
  /** 中断检查（任务暂停 / 取消） */
  isInterrupted?: () => boolean
  /** 直播播放列表轮询间隔（毫秒，默认 4000） */
  pollMs?: number
}

/** 拉取文本（含重试与中断响应） */
async function fetchText(
  url: string,
  tries: number,
  abortSignal?: AbortSignal,
  isInterrupted?: () => boolean
): Promise<string> {
  let lastError = ''
  for (let attempt = 1; attempt <= tries; attempt++) {
    if (abortSignal?.aborted || isInterrupted?.()) throw new Error('已中断')
    try {
      const res = await getHttpClient().get(url, {
        responseType: 'text',
        timeout: 30000,
        headers: { referer: 'https://x.com/' },
        signal: abortSignal
      })
      return typeof res.data === 'string' ? res.data : String(res.data)
    } catch (err) {
      lastError = (err as Error).message || '未知错误'
      if (attempt < tries) await sleep(2000 * attempt)
    }
  }
  throw new Error(lastError)
}

/** 可被中断的休眠（分片轮询间隔用） */
async function interruptibleSleep(
  ms: number,
  abortSignal?: AbortSignal,
  isInterrupted?: () => boolean
): Promise<void> {
  const step = 250
  let waited = 0
  while (waited < ms) {
    if (abortSignal?.aborted || isInterrupted?.()) return
    await sleep(Math.min(step, ms - waited))
    waited += step
  }
}

function segFileName(seq: number): string {
  return `seg_${String(seq).padStart(8, '0')}`
}

const INIT_FILE = 'init.bin'

/** 下载 HLS 流（直播自动等待结束；已下载分片自动续传） */
export async function downloadHls(input: HlsDownloadInput): Promise<DownloadResult> {
  const {
    playlistUrl,
    destPath,
    skipExisting,
    qualityHeight,
    maxRetries,
    abortSignal,
    onProgress,
    onLog,
    isInterrupted,
    pollMs = 4000
  } = input

  if (skipExisting && existsSync(destPath)) {
    let size = 0
    try {
      size = statSync(destPath).size
    } catch {
      /* ignore */
    }
    return { status: 'skipped', bytes: size }
  }

  const partsDir = `${destPath}.parts`
  try {
    mkdirSync(partsDir, { recursive: true })
  } catch (err) {
    return { status: 'failed', error: `无法创建临时目录：${(err as Error).message}` }
  }

  const interrupted = (): boolean => !!abortSignal?.aborted || !!isInterrupted?.()

  // 1. 拉取播放列表并解析（master 时按清晰度选变体）
  let listUrl = playlistUrl
  let media: HlsMediaInfo
  try {
    let text = await fetchText(listUrl, Math.min(3, maxRetries), abortSignal, isInterrupted)
    if (/^#EXT-X-STREAM-INF/m.test(text)) {
      const variants = parseMasterPlaylist(text, listUrl)
      const picked = pickVariant(variants, qualityHeight)
      if (!picked) return { status: 'failed', error: '播放列表中没有可用的清晰度变体' }
      onLog?.(
        'info',
        `已选择清晰度：${picked.height > 0 ? `${picked.height}p` : '未知'}（${Math.round(picked.bandwidth / 1000)} kbps）`
      )
      listUrl = picked.url
      text = await fetchText(listUrl, Math.min(3, maxRetries), abortSignal, isInterrupted)
    }
    media = parseMediaPlaylist(text)
    if (media.segments.length === 0) {
      return { status: 'failed', error: '播放列表中没有可下载的分片（可能地址已过期）' }
    }
  } catch (err) {
    if (interrupted()) return { status: 'failed', error: '已中断' }
    return { status: 'failed', error: `播放列表获取失败：${(err as Error).message}` }
  }

  if (!media.hasEndList) {
    onLog?.('info', '检测到直播进行中：将持续接收分片直到直播结束（可随时暂停 / 取消，进度保留）')
  }

  const referer = 'https://x.com/'
  let doneCount = 0
  let totalBytes = 0

  try {
    // 2. 分片下载循环（直播时轮询播放列表直至 ENDLIST）
    for (;;) {
      if (interrupted()) return { status: 'failed', error: '已中断' }

      // 初始化段（fMP4）
      if (media.mapUri) {
        const initPath = join(partsDir, INIT_FILE)
        if (!existsSync(initPath)) {
          let initUrl = media.mapUri
          try {
            initUrl = new URL(media.mapUri, listUrl).toString()
          } catch {
            /* 已是绝对地址 */
          }
          const r = await downloadFile(
            { url: initUrl, destPath: initPath, skipExisting: true, referer, abortSignal, onProgress },
            maxRetries
          )
          if (r.status === 'failed') {
            if (interrupted()) return { status: 'failed', error: '已中断' }
            return { status: 'failed', error: `初始化段下载失败：${r.error}（已保留分片，重试可续传）` }
          }
          totalBytes += r.bytes
        }
      }

      // 待下载分片
      const pending = media.segments.filter((s) => !existsSync(join(partsDir, segFileName(s.seq))))
      if (pending.length > 0 && !media.hasEndList) {
        onLog?.('info', `新增 ${pending.length} 个分片待接收（累计已完成 ${doneCount} 个）`)
      }
      for (const seg of pending) {
        if (interrupted()) return { status: 'failed', error: '已中断' }
        let segUrl = seg.uri
        try {
          segUrl = new URL(seg.uri, listUrl).toString()
        } catch {
          /* 已是绝对地址 */
        }
        const r = await downloadFile(
          {
            url: segUrl,
            destPath: join(partsDir, segFileName(seg.seq)),
            skipExisting: true,
            referer,
            abortSignal,
            onProgress
          },
          maxRetries
        )
        if (r.status === 'failed') {
          if (interrupted()) return { status: 'failed', error: '已中断' }
          return {
            status: 'failed',
            error: `分片 #${seg.seq} 下载失败：${r.error}（已保留已完成分片，重试可续传）`
          }
        }
        if (r.status === 'downloaded') totalBytes += r.bytes
        doneCount++
        if (doneCount % 40 === 0) onLog?.('info', `已接收 ${doneCount} 个分片`)
      }

      if (media.hasEndList) break

      // 直播：等待后拉取更新的播放列表
      await interruptibleSleep(pollMs, abortSignal, isInterrupted)
      if (interrupted()) return { status: 'failed', error: '已中断' }
      try {
        const text = await fetchText(listUrl, Math.min(3, maxRetries), abortSignal, isInterrupted)
        media = parseMediaPlaylist(text)
      } catch (err) {
        if (interrupted()) return { status: 'failed', error: '已中断' }
        return {
          status: 'failed',
          error: `直播播放列表更新失败：${(err as Error).message}（已保留分片，重试可续传）`
        }
      }
    }

    // 3. 合并：init 段 + 全部分片按序拼接
    onLog?.('info', '直播 / 点播已结束，正在合并分片为 MP4 文件…')
    const files: Array<{ seq: number; path: string }> = []
    const initPath = join(partsDir, INIT_FILE)
    for (const name of readdirSync(partsDir)) {
      if (name === INIT_FILE) continue
      const m = name.match(/^seg_(\d+)$/)
      if (m) files.push({ seq: Number(m[1]), path: join(partsDir, name) })
    }
    files.sort((a, b) => a.seq - b.seq)
    if (files.length === 0) return { status: 'failed', error: '没有可合并的分片' }

    const mergingPath = `${destPath}.merging`
    const out = createWriteStream(mergingPath)
    try {
      await new Promise<void>((resolve, reject) => {
        out.on('error', reject)
        out.on('finish', resolve)
        void (async () => {
          try {
            const sources = existsSync(initPath) ? [initPath, ...files.map((f) => f.path)] : files.map((f) => f.path)
            for (const p of sources) {
              const buf = await fsp.readFile(p)
              if (!out.write(buf)) {
                await new Promise<void>((r) => out.once('drain', r))
              }
            }
            out.end()
          } catch (err) {
            out.destroy()
            reject(err)
          }
        })()
      })
    } catch (err) {
      try {
        await fsp.unlink(mergingPath)
      } catch {
        /* ignore */
      }
      return { status: 'failed', error: `分片合并失败：${(err as Error).message}（已保留分片，重试可续传）` }
    }

    mkdirSync(dirname(destPath), { recursive: true })
    // Windows 上 rename 不覆盖已有文件：目标已存在时先移除（重试补下场景）
    try {
      if (existsSync(destPath)) await fsp.rm(destPath, { force: true })
    } catch {
      /* ignore */
    }
    await fsp.rename(mergingPath, destPath)
    // 清理临时分片目录
    try {
      await fsp.rm(partsDir, { recursive: true, force: true })
    } catch {
      /* 清理失败不影响结果 */
    }
    const finalSize = statSync(destPath).size
    onLog?.('success', `直播视频已保存（合计 ${doneCount} 个分片）`)
    return { status: 'downloaded', bytes: finalSize || totalBytes }
  } catch (err) {
    if (interrupted()) return { status: 'failed', error: '已中断' }
    return { status: 'failed', error: (err as Error).message || '未知错误' }
  }
}

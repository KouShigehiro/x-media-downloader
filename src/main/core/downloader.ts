/** 文件下载器：并发控制、断点续传、失败重试、跳过已存在 */
import { createWriteStream, existsSync, mkdirSync, promises as fsp, statSync } from 'fs'
import { dirname } from 'path'
import { AxiosResponse } from 'axios'
import { getHttpClient } from './xClient'
import { sleep } from './util'

export interface DownloadTaskInput {
  url: string
  destPath: string
  skipExisting: boolean
  referer?: string
  abortSignal?: AbortSignal
  onProgress?: (deltaBytes: number) => void
}

export type DownloadResult =
  | { status: 'downloaded'; bytes: number }
  | { status: 'skipped'; bytes: number }
  | { status: 'failed'; error: string }

/** 下载单个文件（支持 .part 断点续传与重试） */
export async function downloadFile(input: DownloadTaskInput, maxRetries = 3): Promise<DownloadResult> {
  const { url, destPath, skipExisting, referer, abortSignal, onProgress } = input

  if (skipExisting && existsSync(destPath)) {
    let size = 0
    try {
      size = statSync(destPath).size
    } catch {
      /* ignore */
    }
    return { status: 'skipped', bytes: size }
  }

  mkdirSync(dirname(destPath), { recursive: true })
  const partPath = `${destPath}.part`

  let lastError = ''
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    if (abortSignal?.aborted) return { status: 'failed', error: '已取消' }
    try {
      let startBytes = 0
      if (existsSync(partPath)) {
        try {
          startBytes = statSync(partPath).size
        } catch {
          startBytes = 0
        }
      }

      const headers: Record<string, string> = {
        referer: referer || 'https://x.com/'
      }
      if (startBytes > 0) headers['range'] = `bytes=${startBytes}-`

      const res: AxiosResponse<NodeJS.ReadableStream> = await getHttpClient().get(url, {
        responseType: 'stream',
        headers,
        signal: abortSignal,
        timeout: 120000,
        validateStatus: (s) => (s >= 200 && s < 300) || s === 416
      })

      if (res.status === 416) {
        // Range 超出文件长度：视为已下载完毕
        try {
          await fsp.rename(partPath, destPath)
        } catch {
          /* ignore */
        }
        return { status: 'downloaded', bytes: startBytes }
      }

      const isResume = res.status === 206
      const finalStart = isResume ? startBytes : 0
      const stream = createWriteStream(partPath, { flags: finalStart > 0 ? 'a' : 'w' })

      let received = 0
      await new Promise<void>((resolve, reject) => {
        const body = res.data as unknown as NodeJS.ReadableStream & { destroy?: (e?: Error) => void }
        body.on('data', (chunk: Buffer) => {
          received += chunk.length
          onProgress?.(chunk.length)
        })
        body.on('error', reject)
        stream.on('error', reject)
        body.pipe(stream)
        stream.on('finish', () => resolve())
        const onAbort = (): void => {
          body.destroy?.()
          stream.destroy()
          reject(new Error('已取消'))
        }
        if (abortSignal) abortSignal.addEventListener('abort', onAbort, { once: true })
      })

      await fsp.rename(partPath, destPath)
      return { status: 'downloaded', bytes: finalStart + received }
    } catch (err: unknown) {
      const e = err as { message?: string; code?: string }
      if (abortSignal?.aborted) return { status: 'failed', error: '已取消' }
      lastError = e?.message || e?.code || '未知错误'
      if (attempt < maxRetries) await sleep(1500 * attempt)
    }
  }
  return { status: 'failed', error: lastError }
}

/** 简易并发队列 */
export class ConcurrencyQueue {
  private limit: number
  private running = 0
  private queue: Array<() => void> = []

  constructor(limit: number) {
    this.limit = Math.max(1, limit)
  }

  setLimit(limit: number): void {
    this.limit = Math.max(1, limit)
    this.pump()
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.running >= this.limit) {
      await new Promise<void>((resolve) => this.queue.push(resolve))
    }
    this.running++
    try {
      return await fn()
    } finally {
      this.running--
      this.pump()
    }
  }

  private pump(): void {
    while (this.running < this.limit && this.queue.length > 0) {
      const next = this.queue.shift()
      next?.()
    }
  }

  get active(): number {
    return this.running
  }

  get pending(): number {
    return this.queue.length
  }
}

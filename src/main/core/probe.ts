/**
 * UserMedia 深翻探针（调试用）：--probe-usermedia=<用户名>
 * 逐个翻页拉取用户媒体时间线，输出每页原始指令结构 / 推文数 / cursor 状态，
 * 用于诊断「最新媒体」全量翻页行为（空页、深翻截断等）。
 * 与安装版共享同一 userData（%APPDATA%/x-media-downloader）时可直接解密 Cookie。
 */
import { app } from 'electron'
import { writeFileSync } from 'fs'
import { join } from 'path'
import { graphql } from './endpoints'
import { collectEntries, parseTweetResults, GQL_FEATURES, resolveUser } from './userMedia'
import { getCookie } from './settings'

/** 最多探测页数 */
const MAX_PAGES = 10
/** 连续空页达到该值即停止（避免无意义翻页） */
const MAX_EMPTY_STREAK = 4

export async function runUserMediaProbe(screenName: string): Promise<void> {
  const lines: string[] = []
  const log = (s: string): void => {
    const line = `[${new Date().toLocaleTimeString()}] ${s}`
    lines.push(line)
    console.log('[PROBE]', line)
  }
  try {
    const cookie = getCookie()
    log(`Cookie 解密：${cookie ? `成功（${cookie.length} 字符）` : '失败或为空'}`)
    if (!cookie) throw new Error('Cookie 不可用，无法探测')

    const user = await resolveUser(screenName, {
      onWait: (ms, reason) => log(`等待 ${Math.round(ms / 1000)} 秒：${reason}`)
    })
    log(`用户解析：id=${user.id} @${user.screenName} 注册=${user.createdAt || '未知'}`)

    let cursor: string | null = null
    let emptyStreak = 0
    for (let page = 1; page <= MAX_PAGES; page++) {
      const variables: Record<string, unknown> = {
        userId: user.id,
        count: 40,
        includePromotedContent: false,
        withClientEventToken: false,
        withBirdwatchNotes: false,
        withVoice: false,
        withV2Timeline: true
      }
      if (cursor) variables.cursor = cursor

      const t0 = Date.now()
      let data: unknown
      try {
        data = await graphql(
          'UserMedia',
          variables,
          GQL_FEATURES,
          { onWait: (ms, reason) => log(`[第 ${page} 页] ${reason}`) },
          { withArticlePlainText: false }
        )
      } catch (err) {
        log(`[第 ${page} 页] 请求失败：${err instanceof Error ? err.message : String(err)}`)
        break
      }

      const result = (data as { data?: { user?: { result?: Record<string, unknown> } } })?.data?.user?.result
      const timeline = (result?.timeline_v2 || result?.timeline) as
        | { timeline?: { instructions?: unknown[] } }
        | undefined
      const instructions = timeline?.timeline?.instructions || []
      const insSummary = instructions
        .map((i) => {
          const ins = i as { type?: string; entries?: unknown[] }
          return `${ins.type}${ins.entries ? `(${ins.entries.length})` : ''}`
        })
        .join(', ')
      const { tweets: raw, cursor: nextCursor } = collectEntries(instructions)
      const parsed = parseTweetResults(raw, {
        includeRetweets: false,
        imageQuality: 'large',
        videoQuality: 'best'
      })
      const dates = parsed.map((t) => t.createdAt || '').filter(Boolean)
      log(
        `[第 ${page} 页] 原始推文=${raw.length} 媒体推文=${parsed.length} 最新=${dates[0] || '-'} 最旧=${dates[dates.length - 1] || '-'} 用时=${Date.now() - t0}ms`
      )
      log(
        `[第 ${page} 页] instructions=[${insSummary}] cursor=${nextCursor ? `${nextCursor.slice(0, 40)}...(len ${nextCursor.length})` : 'NULL'}`
      )
      if (raw.length === 0) {
        // 空页是核心疑点：dump 原始指令结构，判断服务端到底返回了什么
        log(`[第 ${page} 页] 空页（连续第 ${emptyStreak + 1} 次），指令 JSON 片段：${JSON.stringify(instructions).slice(0, 1500)}`)
      }
      if (!nextCursor) {
        log('Bottom cursor 为空，时间线已到底')
        break
      }
      cursor = nextCursor
      if (raw.length === 0) {
        emptyStreak++
        if (emptyStreak >= MAX_EMPTY_STREAK) {
          log(`连续空页 ${emptyStreak} 次，停止探测`)
          break
        }
      } else {
        emptyStreak = 0
      }
    }
    log('探测完成')
  } catch (err) {
    log(`探测失败：${err instanceof Error ? err.message : String(err)}`)
  } finally {
    try {
      writeFileSync(join(app.getPath('userData'), 'probe-result.log'), lines.join('\r\n'), 'utf-8')
      console.log('[PROBE] 日志已写入', join(app.getPath('userData'), 'probe-result.log'))
    } catch {
      /* ignore */
    }
    app.exit(0)
  }
}

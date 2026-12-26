/** 用户媒体抓取：用户名解析 + UserMedia 时间线分页 */
import { ImageQuality, VideoQuality } from '../../shared/types'
import { graphql, GraphqlHooks } from './endpoints'
import { XApiError } from './xClient'
import { MediaEntity, ResolvedMedia, resolveMediaEntity } from './media'

/** 接口所需的功能开关（X 的 GraphQL 接口要求传入，缺失会报错；取值参考社区活跃项目的最新维护值） */
export const GQL_FEATURES: Record<string, boolean> = {
  articles_preview_enabled: true,
  c9s_tweet_anatomy_moderator_badge_enabled: true,
  communities_web_enable_tweet_community_results_fetch: true,
  creator_subscriptions_quote_tweet_preview_enabled: false,
  creator_subscriptions_tweet_preview_api_enabled: true,
  freedom_of_speech_not_reach_fetch_enabled: true,
  graphql_is_translatable_rweb_tweet_is_translatable_enabled: true,
  longform_notetweets_consumption_enabled: true,
  longform_notetweets_inline_media_enabled: true,
  longform_notetweets_rich_text_read_enabled: true,
  premium_content_api_read_enabled: false,
  profile_label_improvements_pcf_label_in_post_enabled: false,
  responsive_web_edit_tweet_api_enabled: true,
  responsive_web_enhance_cards_enabled: false,
  responsive_web_graphql_exclude_directive_enabled: true,
  responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
  responsive_web_graphql_timeline_navigation_enabled: true,
  responsive_web_grok_analysis_button_from_backend: false,
  responsive_web_grok_analyze_button_fetch_trends_enabled: false,
  responsive_web_grok_analyze_post_followups_enabled: false,
  responsive_web_grok_community_note_auto_translation_is_enabled: false,
  responsive_web_grok_image_annotation_enabled: false,
  responsive_web_grok_imagine_annotation_enabled: false,
  responsive_web_grok_share_attachment_enabled: false,
  responsive_web_grok_show_grok_translated_post: true,
  responsive_web_jetfuel_frame: false,
  responsive_web_media_download_video_enabled: false,
  responsive_web_profile_redirect_enabled: true,
  responsive_web_twitter_article_tweet_consumption_enabled: true,
  rweb_tipjar_consumption_enabled: true,
  rweb_video_screen_enabled: true,
  rweb_video_timestamps_enabled: true,
  standardized_nudges_misinfo: true,
  tweet_awards_web_tipping_enabled: false,
  tweet_with_visibility_results_prefer_gql_limited_actions_policy_enabled: true,
  tweet_with_visibility_results_prefer_gql_media_interstitial_enabled: false,
  tweetypie_unmention_optimization_enabled: true,
  verified_phone_label_enabled: false,
  view_counts_everywhere_api_enabled: true
}

/** UserMedia 时间线所需的字段开关 */
const MEDIA_FIELD_TOGGLES: Record<string, boolean> = {
  withArticlePlainText: false
}

export interface ResolvedUser {
  id: string
  screenName: string
  name: string
  /** 注册时间（用于「日期分段下载」自动开始日期） */
  createdAt?: string
  /** 是否受限（锁推）账号：内容仅对被批准的关注者可见 */
  isProtected?: boolean
}

interface UserByScreenNameResp {
  data?: {
    user?: {
      result?: {
        __typename?: string
        rest_id?: string
        reason?: string
        legacy?: { screen_name?: string; name?: string; created_at?: string; protected?: boolean }
        core?: { screen_name?: string; name?: string; created_at?: string }
        /** 新版结构的锁推标志（legacy 移除后 protected 迁移至此处） */
        privacy?: { protected?: boolean }
      }
    }
  }
}

/** 用户名 -> 用户信息 */
export async function resolveUser(screenName: string, hooks: GraphqlHooks = {}): Promise<ResolvedUser> {
  const variables = {
    screen_name: screenName,
    withSafetyModeUserFields: true
  }
  const data = await graphql<UserByScreenNameResp>('UserByScreenName', variables, GQL_FEATURES, hooks)
  const result = data?.data?.user?.result
  if (!result) throw new XApiError(`无法找到用户 @${screenName}，请检查用户名是否正确`)
  if (result.__typename === 'UserUnavailable' || result.reason) {
    throw new XApiError(`用户 @${screenName} 不可用（可能已注销或受限）`)
  }
  const restId = result.rest_id
  const sn = result.core?.screen_name || result.legacy?.screen_name || screenName
  const name = result.core?.name || result.legacy?.name || sn
  const createdAt = result.core?.created_at || result.legacy?.created_at
  // 锁推标志：旧结构在 legacy.protected，新结构迁移至 privacy.protected
  const isProtected = result.legacy?.protected === true || result.privacy?.protected === true
  if (!restId) throw new XApiError(`无法解析用户 @${screenName} 的信息`)
  return { id: restId, screenName: sn, name, createdAt, isProtected }
}

/* ---------------- 推文解析 ---------------- */

export interface ParsedTweet {
  tweetId: string
  createdAt?: string
  /** 推文正文（命名模板 %CONTENT%） */
  fullText: string
  /** 话题标签（命名模板 %TAGS%） */
  tags: string[]
  authorScreenName: string
  /** 作者昵称（命名模板 %USER_NAME%） */
  authorName: string
  authorId: string
  isRetweet: boolean
  /** 媒体实体列表（已解析为可下载项） */
  media: ResolvedMedia[]
}

type AnyRec = Record<string, unknown>

function unwrapTweet(resultIn: unknown): AnyRec | null {
  if (!resultIn || typeof resultIn !== 'object') return null
  let result = resultIn as AnyRec
  if (result.__typename === 'TweetWithVisibilityResults' && result.tweet) {
    result = result.tweet as AnyRec
  }
  if (result.__typename === 'TweetUnavailable' || result.reason) return null
  if (!result.legacy && !result.core && !result.rest_id) return null
  return result
}

function extractMediaEntities(tweet: AnyRec): MediaEntity[] {
  const legacy = tweet.legacy as AnyRec | undefined
  const ext = legacy?.extended_entities as AnyRec | undefined
  const ent = legacy?.entities as AnyRec | undefined
  const list = (ext?.media || ent?.media) as MediaEntity[] | undefined
  return list || []
}

export function extractAuthor(tweet: AnyRec): { screenName: string; name: string; id: string } {
  const core = tweet.core as AnyRec | undefined
  const userRes = (core?.user_results || tweet.user_results) as AnyRec | undefined
  const user = userRes?.result as AnyRec | undefined
  // X 新版响应将用户名等核心字段放在 user.core（旧版在 user.legacy），两者都要读取
  const userCore = user?.core as AnyRec | undefined
  const legacy = user?.legacy as AnyRec | undefined
  const sn = (userCore?.screen_name as string) || (legacy?.screen_name as string) || ''
  const name = (userCore?.name as string) || (legacy?.name as string) || ''
  const id = (user?.rest_id as string) || ''
  return { screenName: sn, name, id }
}

function extractTags(tweet: AnyRec): string[] {
  const legacy = tweet.legacy as AnyRec | undefined
  const ent = legacy?.entities as AnyRec | undefined
  const hashtags = ent?.hashtags as Array<{ text?: string }> | undefined
  if (!Array.isArray(hashtags)) return []
  return hashtags.map((h) => h?.text || '').filter(Boolean)
}

function parseOneTweet(
  tweetIn: unknown,
  opts: { includeRetweets: boolean; imageQuality: ImageQuality; videoQuality: VideoQuality }
): ParsedTweet | null {
  const tweet = unwrapTweet(tweetIn)
  if (!tweet) return null
  const tweetId = (tweet.rest_id as string) || ((tweet.legacy as AnyRec | undefined)?.id_str as string) || ''
  if (!tweetId) return null

  let target = tweet
  let isRetweet = false
  const rt = (tweet.legacy as AnyRec | undefined)?.retweeted_status_result as AnyRec | undefined
  if (rt?.result) {
    const rtTweet = unwrapTweet(rt.result)
    if (rtTweet) {
      isRetweet = true
      if (!opts.includeRetweets) return null
      target = rtTweet
    }
  }

  let entities = extractMediaEntities(target)
  // 引用推文媒体（includeRetweets 开启时一并下载）
  if (entities.length === 0 && opts.includeRetweets) {
    const quoted = (target.legacy as AnyRec | undefined)?.quoted_status_result as AnyRec | undefined
    if (quoted?.result) {
      const qTweet = unwrapTweet(quoted.result)
      if (qTweet) entities = extractMediaEntities(qTweet)
    }
  }
  if (entities.length === 0) return null

  const media: ResolvedMedia[] = []
  for (const e of entities) {
    const r = resolveMediaEntity(e, opts.imageQuality, opts.videoQuality)
    if (r) media.push(r)
  }
  if (media.length === 0) return null

  const author = extractAuthor(target)
  const originAuthor = extractAuthor(tweet)
  const useOrigin = !isRetweet || !author.screenName
  return {
    tweetId: (target.rest_id as string) || tweetId,
    createdAt: (target.legacy as AnyRec | undefined)?.created_at as string | undefined,
    fullText: ((target.legacy as AnyRec | undefined)?.full_text as string) || '',
    tags: extractTags(target),
    authorScreenName: useOrigin ? originAuthor.screenName || author.screenName : author.screenName,
    authorName: useOrigin ? originAuthor.name || author.name : author.name,
    authorId: useOrigin ? originAuthor.id || author.id : author.id,
    isRetweet,
    media
  }
}

export function collectEntries(instructions: unknown[]): { tweets: unknown[]; cursor: string | null } {
  const tweets: unknown[] = []
  let cursor: string | null = null
  for (const ins of instructions || []) {
    const instr = ins as AnyRec
    if (instr.type === 'TimelineAddEntries' && Array.isArray(instr.entries)) {
      for (const entry of instr.entries as AnyRec[]) {
        const content = entry.content as AnyRec | undefined
        if (!content) continue
        if (content.entryType === 'TimelineTimelineCursor' && content.cursorType === 'Bottom') {
          cursor = (content.value as string) || cursor
        } else if (content.entryType === 'TimelineTimelineItem') {
          const item = content.itemContent as AnyRec | undefined
          if (item?.itemType === 'TimelineTweet' && item?.tweet_results) {
            tweets.push((item.tweet_results as AnyRec).result)
          }
        } else if (content.entryType === 'TimelineTimelineModule') {
          const items = content.items as AnyRec[] | undefined
          for (const it of items || []) {
            const item = it.item as AnyRec | undefined
            const itemContent = item?.itemContent as AnyRec | undefined
            if (itemContent?.itemType === 'TimelineTweet' && itemContent?.tweet_results) {
              tweets.push((itemContent.tweet_results as AnyRec).result)
            }
          }
        }
      }
    } else if (instr.type === 'TimelineAddToModule' && Array.isArray(instr.moduleItems)) {
      for (const it of instr.moduleItems as AnyRec[]) {
        // 媒体网格（profile-grid）翻页时，推文经 TimelineAddToModule 追加，
        // 条目包装在 item 字段内：moduleItems[i].item.itemContent（兼容无包装形态）
        const item = (it.item as AnyRec | undefined) || it
        const itemContent = item.itemContent as AnyRec | undefined
        if (itemContent?.itemType === 'TimelineTweet' && itemContent?.tweet_results) {
          tweets.push((itemContent.tweet_results as AnyRec).result)
        }
      }
    }
  }
  return { tweets, cursor }
}

export interface FetchMediaPageResult {
  tweets: ParsedTweet[]
  nextCursor: string | null
  /** 本页扫描到的原始推文数（用于进度统计） */
  scannedCount: number
}

/** 批量解析时间线返回的推文（含去重，UserMedia 与高级搜索共用） */
export function parseTweetResults(
  rawTweets: unknown[],
  opts: { includeRetweets: boolean; imageQuality: ImageQuality; videoQuality: VideoQuality }
): ParsedTweet[] {
  const parsed: ParsedTweet[] = []
  for (const raw of rawTweets) {
    const t = parseOneTweet(raw, opts)
    if (t) parsed.push(t)
  }
  // 去重（同一推文可能因模块化返回重复）
  const seen = new Set<string>()
  return parsed.filter((t) => {
    const key = `${t.tweetId}_${t.media.length}_${t.media[0]?.url || ''}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

interface UserMediaResp {
  data?: {
    user?: {
      result?: {
        timeline_v2?: { timeline?: { instructions?: unknown[] } }
        timeline?: { timeline?: { instructions?: unknown[] } }
      }
    }
  }
}

/** 拉取一页用户媒体时间线 */
export async function fetchUserMediaPage(
  userId: string,
  cursor: string | null,
  opts: { includeRetweets: boolean; imageQuality: ImageQuality; videoQuality: VideoQuality },
  hooks: GraphqlHooks = {}
): Promise<FetchMediaPageResult> {
  const variables: Record<string, unknown> = {
    userId,
    count: 40,
    includePromotedContent: false,
    withClientEventToken: false,
    withBirdwatchNotes: false,
    withVoice: false,
    withV2Timeline: true
  }
  if (cursor) variables.cursor = cursor

  const data = await graphql<UserMediaResp>('UserMedia', variables, GQL_FEATURES, hooks, MEDIA_FIELD_TOGGLES)
  const result = data?.data?.user?.result
  const instructions = result?.timeline_v2?.timeline?.instructions || result?.timeline?.timeline?.instructions
  if (!instructions) {
    // 用户无媒体或无权限时，X 可能返回空数据
    return { tweets: [], nextCursor: null, scannedCount: 0 }
  }
  const { tweets: rawTweets, cursor: nextCursor } = collectEntries(instructions)
  return { tweets: parseTweetResults(rawTweets, opts), nextCursor, scannedCount: rawTweets.length }
}

/** 关注列表抓取：Following 时间线分页 + 账号信息解析 */
import { GraphqlHooks, graphql } from './endpoints'
import { GQL_FEATURES } from './userMedia'

/** 被关注账号的信息（用于 TXT / XLSX 导出） */
export interface FollowingUser {
  id: string
  screenName: string
  /** 昵称 */
  name: string
  /** 简介（可能为空） */
  bio: string
  /** 锁推（受保护）账号 */
  isProtected: boolean
  followersCount?: number
  followingCount?: number
  /** 注册时间（X 原始格式，如 "Wed Dec 24 20:25:22 +0000 2008"） */
  createdAt?: string
}

type AnyRec = Record<string, unknown>

/**
 * 解析单条用户结果（兼容 X 用户对象的两种结构；不可用账号返回 null）。
 * - 新版结构：核心字段在 core；锁推在 privacy.protected；简介在 profile_bio.description；
 *   粉丝/关注数在 relationship_counts.followers / following（legacy 字段已整体移除）
 * - 旧版结构：相应字段位于 legacy（screen_name / protected / description / followers_count / friends_count）
 */
function parseFollowingUser(resultIn: unknown): FollowingUser | null {
  if (!resultIn || typeof resultIn !== 'object') return null
  const user = resultIn as AnyRec
  if (user.__typename === 'UserUnavailable' || user.reason) return null
  const restId = (user.rest_id as string) || ''
  const core = user.core as AnyRec | undefined
  const legacy = user.legacy as AnyRec | undefined
  const privacy = user.privacy as AnyRec | undefined
  const profileBio = user.profile_bio as AnyRec | undefined
  const relCounts = user.relationship_counts as AnyRec | undefined
  const screenName = (core?.screen_name as string) || (legacy?.screen_name as string) || ''
  if (!restId || !screenName) return null
  return {
    id: restId,
    screenName,
    name: (core?.name as string) || (legacy?.name as string) || screenName,
    bio: (legacy?.description as string) || (profileBio?.description as string) || '',
    isProtected: legacy?.protected === true || privacy?.protected === true,
    followersCount:
      (legacy?.followers_count as number | undefined) ?? (relCounts?.followers as number | undefined),
    followingCount: (legacy?.friends_count as number | undefined) ?? (relCounts?.following as number | undefined),
    createdAt: (core?.created_at as string) || (legacy?.created_at as string) || undefined
  }
}

/** 从时间线指令中收集用户条目与 Bottom 游标（兼容 TimelineAddToModule 包装形态） */
export function collectFollowingEntries(instructions: unknown[]): { users: unknown[]; cursor: string | null } {
  const users: unknown[] = []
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
          if (item?.itemType === 'TimelineUser' && item?.user_results) {
            users.push((item.user_results as AnyRec).result)
          }
        } else if (content.entryType === 'TimelineTimelineModule') {
          const items = content.items as AnyRec[] | undefined
          for (const it of items || []) {
            const item = it.item as AnyRec | undefined
            const itemContent = item?.itemContent as AnyRec | undefined
            if (itemContent?.itemType === 'TimelineUser' && itemContent?.user_results) {
              users.push((itemContent.user_results as AnyRec).result)
            }
          }
        }
      }
    } else if (instr.type === 'TimelineAddToModule' && Array.isArray(instr.moduleItems)) {
      for (const it of instr.moduleItems as AnyRec[]) {
        // 模块追加时条目可能包装在 item 字段内：moduleItems[i].item.itemContent
        const item = (it.item as AnyRec | undefined) || it
        const itemContent = item.itemContent as AnyRec | undefined
        if (itemContent?.itemType === 'TimelineUser' && itemContent?.user_results) {
          users.push((itemContent.user_results as AnyRec).result)
        }
      }
    }
  }
  return { users, cursor }
}

interface FollowingResp {
  data?: {
    user?: {
      result?: {
        timeline?: { timeline?: { instructions?: unknown[] } }
        timeline_v2?: { timeline?: { instructions?: unknown[] } }
      }
    }
  }
}

export interface FetchFollowingPageResult {
  users: FollowingUser[]
  nextCursor: string | null
}

/** 拉取一页关注列表（count=20 与社区实现一致；无关注或不可见时返回空页） */
export async function fetchFollowingPage(
  userId: string,
  cursor: string | null,
  hooks: GraphqlHooks = {}
): Promise<FetchFollowingPageResult> {
  const variables: Record<string, unknown> = {
    userId,
    count: 20,
    includePromotedContent: false
  }
  if (cursor) variables.cursor = cursor

  const data = await graphql<FollowingResp>('Following', variables, GQL_FEATURES, hooks)
  const result = data?.data?.user?.result
  const instructions = result?.timeline?.timeline?.instructions || result?.timeline_v2?.timeline?.instructions
  if (!instructions) return { users: [], nextCursor: null }
  const { users: rawUsers, cursor: nextCursor } = collectFollowingEntries(instructions)
  const users: FollowingUser[] = []
  for (const raw of rawUsers) {
    const u = parseFollowingUser(raw)
    if (u) users.push(u)
  }
  return { users, nextCursor }
}

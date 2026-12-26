/** 共享类型定义（主进程 / preload / 渲染层共用） */

export type ImageQuality = 'orig' | '4096' | 'large' | 'medium'
export type VideoQuality = 'best' | '1080' | '720' | '480'

/** 限速策略：auto = 自动跟随 X 返回的限速头；fixed = 固定间隔（最小休眠 × 倍率） */
export type RateLimitStrategy = 'auto' | 'fixed'

/** 限速策略显示名（设置界面与任务日志共用） */
export const RATE_LIMIT_STRATEGY_LABELS: Record<RateLimitStrategy, string> = {
  auto: '自动（推荐）',
  fixed: '固定间隔'
}

/** 主窗口关闭行为：ask = 每次询问；tray = 最小化到系统托盘；quit = 直接退出程序 */
export type CloseAction = 'ask' | 'tray' | 'quit'

/** Cookie 池中的账号（Cookie 均以 safeStorage 加密存储；主账号 id 固定为 'primary'） */
export interface CookieAccount {
  id: string
  /** 账号显示名（一般为 @screen_name） */
  name: string
  /** safeStorage 加密后的 Cookie 字符串（base64） */
  encryptedCookie: string
  createdAt: number
}

export interface AppSettings {
  /** Cookie 显示名称（一般为账号名） */
  cookieName: string
  /** safeStorage 加密后的 Cookie 字符串（base64），仅主进程可解密 */
  encryptedCookie: string
  /** 下载保存目录 */
  downloadDir: string
  /** 图片质量 */
  imageQuality: ImageQuality
  /** 视频质量 */
  videoQuality: VideoQuality
  /** 是否包含转推 / 引用推文的媒体 */
  includeRetweets: boolean
  /** 每个用户最大扫描推文数（0 表示不限制） */
  maxTweetsPerUser: number
  /** 请求最小休眠时间（毫秒） */
  minSleepMs: number
  /** 休眠倍率 */
  sleepMultiplier: number
  /** 文件下载并发数 */
  downloadConcurrency: number
  /** 代理地址，如 http://127.0.0.1:7890 或 socks5://127.0.0.1:7890，空串为直连 */
  proxyUrl: string
  /** 媒体文件名模板 */
  fileNameTemplate: string
  /** 子目录聚合模板（空串表示全部放在下载根目录） */
  folderTemplate: string
  /** 跳过已下载的文件 */
  skipExisting: boolean
  /** 限速策略（默认 auto） */
  rateLimitStrategy?: RateLimitStrategy
  /** 请求超时（毫秒，默认 30000） */
  requestTimeoutMs?: number
  /** 最大重试次数（接口请求与文件下载，默认 10） */
  maxRetries?: number
  /** Cookie 池：除主账号外的其他账号 */
  cookiePool?: CookieAccount[]
  /** 当前使用的账号 id（'primary' 为主账号，其余为池中账号 id） */
  activeCookieId?: string
  /** 锁推（受限）用户自动尝试池中其他账号 */
  autoSwitchAccount?: boolean
  /** 主窗口关闭行为（默认 ask=每次询问；tray=最小化到系统托盘；quit=直接退出） */
  closeAction?: CloseAction
}

export function defaultSettings(): AppSettings {
  return {
    cookieName: '',
    encryptedCookie: '',
    downloadDir: '',
    imageQuality: 'orig',
    videoQuality: 'best',
    includeRetweets: true,
    maxTweetsPerUser: 1000,
    minSleepMs: 5000,
    sleepMultiplier: 1.5,
    downloadConcurrency: 3,
    proxyUrl: '',
    fileNameTemplate: DEFAULT_FILE_NAME_TEMPLATE,
    folderTemplate: DEFAULT_FOLDER_TEMPLATE,
    skipExisting: true,
    rateLimitStrategy: 'auto',
    requestTimeoutMs: 30000,
    maxRetries: 10,
    cookiePool: [],
    activeCookieId: 'primary',
    autoSwitchAccount: true,
    closeAction: 'ask'
  }
}

export type TaskStatus = 'pending' | 'running' | 'paused' | 'completed' | 'failed' | 'canceled'

/**
 * latest：直接抓取用户媒体时间线（尽可能向更旧方向持续翻页抓全）
 * archive：高级搜索按日期分段抓取全部历史推文（慢，可从注册时间开始抓全）
 * live：X 直播（HLS 分片流）下载；usernames 字段存放直播源
 *       （x.com/i/broadcasts/{id} 直播链接 / 推文链接 / .m3u8 直链）
 */
export type TaskMode = 'latest' | 'archive' | 'live'

/** 日期分段步进粒度：1 天 / 7 天 / 1 月 */
export type SegmentStep = 'day' | 'week' | 'month'

/** 步进粒度显示名（任务日志与界面共用） */
export const SEGMENT_STEP_LABELS: Record<SegmentStep, string> = {
  day: '1 天',
  week: '7 天',
  month: '1 月'
}

export interface TaskOptions {
  mode: TaskMode
  imageQuality: ImageQuality
  videoQuality: VideoQuality
  includeRetweets: boolean
  maxTweetsPerUser: number
  /** archive 模式：开始日期 YYYY-MM-DD（空 = 自动使用注册时间） */
  startDate?: string
  /** archive 模式：结束日期 YYYY-MM-DD（空 = 今天） */
  endDate?: string
  /** archive 模式：日期分段步进粒度（默认按月） */
  segmentStep?: SegmentStep
  /** 下载使用的账号 id（空 = 跟随当前使用账号；'primary' = 主账号；其余为 Cookie 池账号 id） */
  cookieAccountId?: string
  /** live 模式：目标清晰度（0 = 最佳；按直播提供的清晰度档就近匹配） */
  liveQualityHeight?: number
}

export interface TaskProgress {
  usersTotal: number
  usersDone: number
  scannedTweets: number
  mediaFound: number
  downloaded: number
  skipped: number
  failed: number
  bytesDownloaded: number
  currentUser: string
  /** archive 模式：日期分段总数（自适应拆分时动态增长） */
  segmentsTotal: number
  /** archive 模式：已完成的分段数 */
  segmentsDone: number
  /** archive 模式：当前分段范围文本，如 2015-07-11 ~ 2015-08-11 */
  currentRange: string
  /** archive 模式：生效的开始日期（注册时间或手动指定） */
  effectiveStart: string
  /** 当前下载速度（字节/秒，实时刷新） */
  speedBps: number
}

export interface TaskLogItem {
  t: number
  level: 'info' | 'warn' | 'error' | 'success'
  msg: string
}

/** 下载失败的媒体项（记录重试所需的全部信息） */
export interface FailedMediaItem {
  /** 媒体直链（含质量参数）；live 项为直播源（重试时重新解析获取新令牌）；user 项为「@用户名」 */
  url: string
  /** 目标文件完整路径（重试时直接复用；为空时根据直播源重新计算；user 项为空） */
  destPath: string
  /** 下载方式：file = 普通直链下载；hls = 直播 / HLS 流下载；user = 用户名解析失败（重试时重新解析并重扫） */
  kind?: 'file' | 'hls' | 'user'
  /** hls：目标清晰度（重试时复用） */
  qualityHeight?: number
}

/** 本地缓存的用户信息（避免继续任务时重复调用解析接口） */
export interface CachedUserInfo {
  id: string
  screenName: string
  name: string
  createdAt?: string
  isProtected?: boolean
}

/** latest 模式本地续扫状态（本地查重：断点续扫 / 边界拉新，减少重复接口调用） */
export interface LatestResumeState {
  /** 上次翻页断点（null = 已扫到底或未开始；非空时继续从断点向更旧翻页） */
  cursor: string | null
  /** 已处理的最旧推文 id（从最新扫描时遇到该边界即停，只拉新内容） */
  oldestId: string
}

export interface TaskInfo {
  id: string
  createdAt: number
  updatedAt: number
  usernames: string[]
  options: TaskOptions
  status: TaskStatus
  progress: TaskProgress
  logs: TaskLogItem[]
  /** 下载失败的媒体项（供「重试失败项」使用，补下成功后自动移除） */
  failedItems?: FailedMediaItem[]
  /** latest 模式：本地续扫状态（继续任务时不重复抓取已处理区域） */
  latestResume?: LatestResumeState
  /** archive 模式：已完整扫描到的日期上界（YYYY-MM-DD）；早于今天且不晚于该日期的分段继续时跳过（本地查重） */
  archiveDoneUntil?: string
  /** 已解析用户信息的本地缓存（key = 小写用户名；继续任务时不重复调用解析接口） */
  resolvedUsers?: Record<string, CachedUserInfo>
  error?: string
}

/** 扫描用户直播的结果（Live 页「填 @账号自动获取其全部直播」） */
export interface LiveScanResult {
  ok: boolean
  /** 失败原因（ok=false 时） */
  message?: string
  screenName?: string
  name?: string
  /** 实际扫描的推文数 */
  scannedTweets?: number
  /** 找到的直播列表 */
  broadcasts?: Array<{ id: string; url: string; title: string }>
}

/** 导出关注列表：导出格式 */
export type FollowingExportFormat = 'txt' | 'xlsx'

/** 导出关注列表：进度事件负载（主进程 → 渲染层推送） */
export interface FollowingExportProgress {
  /** resolve=解析目标账号；probe=探测可用账号（锁推目标）；fetching=翻页抓取；writing=写入文件 */
  phase: 'resolve' | 'probe' | 'fetching' | 'writing'
  /** 已抓取页数 */
  pages: number
  /** 已抓取账号数（去重后） */
  count: number
  /** 阶段描述（用于界面展示与日志） */
  message: string
}

/** 导出关注列表：结果 */
export interface FollowingExportResult {
  ok: boolean
  /** 用户取消（保存对话框取消或抓取中取消） */
  canceled?: boolean
  /** 导出文件路径（ok=true 时） */
  path?: string
  /** 导出账号总数 */
  total?: number
  /** 其中锁推（受保护）账号数 */
  protectedCount?: number
  /** 失败原因（ok=false 且非取消时） */
  message?: string
}

/** 导出关注列表：日志条目（主进程 → 渲染层推送） */
export interface FollowingLogItem {
  t: number
  level: 'info' | 'warn' | 'error' | 'success'
  msg: string
}

export interface CookieStatus {
  hasCookie: boolean
  name: string
  screenName?: string
  userId?: string
  valid?: boolean
  checkedAt?: number
}

export interface CookieValidateResult {
  ok: boolean
  screenName?: string
  userId?: string
  error?: string
}

/** Cookie 池列表项（渲染层展示用） */
export interface CookiePoolItem {
  id: string
  name: string
  /** 主账号（不可删除） */
  isPrimary: boolean
  /** 当前使用账号 */
  active: boolean
  hasCookie: boolean
}

/** 网络延迟检测结果 */
export interface LatencyResult {
  ok: boolean
  /** 各次请求耗时（毫秒） */
  samples: number[]
  minMs: number
  avgMs: number
  error?: string
}

/** 接口限速状态快照（设置页展示用） */
export interface RateStateInfo {
  /** 最近一次响应的限速快照（无则为 null） */
  last: { remaining: number; limit: number; reset: number } | null
  /** 距离下一次允许请求的等待时长（毫秒，0 = 就绪） */
  waitMs: number
}

export interface LibraryItem {
  path: string
  name: string
  size: number
  mtime: number
  type: 'image' | 'video'
}

export interface AppInfo {
  version: string
  electronVersion: string
  downloadDir: string
}

export const VIDEO_EXTS = ['.mp4', '.m4v', '.mov', '.webm', '.mkv']
export const IMAGE_EXTS = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif']

/** 默认文件名模板（变量语法与 x-spider 对齐） */
export const DEFAULT_FILE_NAME_TEMPLATE = '%POST_TIME% %USER_SCREEN_NAME% %POST_ID%-%MEDIA_INDEX%%EXT%'
/** 默认子目录模板（按用户名分文件夹） */
export const DEFAULT_FOLDER_TEMPLATE = '%USER_SCREEN_NAME%'

/** 旧版默认模板（用于设置迁移） */
export const LEGACY_DEFAULTS: Array<{ key: 'fileNameTemplate' | 'folderTemplate'; from: string; to: string }> = [
  { key: 'fileNameTemplate', from: '{screenName}_{tweetId}_{index}', to: DEFAULT_FILE_NAME_TEMPLATE },
  { key: 'folderTemplate', from: '{screenName}', to: DEFAULT_FOLDER_TEMPLATE }
]

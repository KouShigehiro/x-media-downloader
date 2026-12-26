/**
 * 文件命名模板引擎（变量语法与示例完整对齐 x-spider）
 *
 * 语法：%VAR% 或 %VAR,param=value%（大小写不敏感）
 *   %POST_TIME%           推文发布时间（YYYY-MM-DD HH-mm-ss）
 *   %POST_TIME,d=1%       仅日期（YYYY-MM-DD）
 *   %CONTENT,t=16%        推文内容截断为 16 个字符（Unicode 安全）
 */

export interface NamingVars {
  /** 推文 ID */
  postId: string
  /** 推文发布时间 */
  postTime: Date | null
  /** 用户 ID */
  userId: string
  /** 用户昵称 */
  userName: string
  /** 用户名（@ 后面的部分） */
  userScreenName: string
  /** 媒体 ID */
  mediaId: string
  /** 媒体宽度 */
  mediaWidth: number
  /** 媒体高度 */
  mediaHeight: number
  /** 媒体在该推文内的序号（从 1 开始） */
  mediaIndex: number
  /** 推文内容 */
  content: string
  /** 媒体类型：photo / video / gif */
  mediaType: string
  /** 文件扩展名（不含点） */
  ext: string
  /** 推文话题标签 */
  tags: string[]
}

/** 可用变量清单（UI 展示用），示例值与 x-spider 文档示例一致 */
export const TEMPLATE_VARIABLES: Array<{ name: string; desc: string; example: string }> = [
  { name: 'POST_ID', desc: '推文 ID', example: '1145141919810' },
  { name: 'POST_TIME', desc: '推文发布日期（,d=1 仅日期）', example: '2024-01-20 16-15-36' },
  { name: 'USER_ID', desc: '用户 ID', example: '1145141919' },
  { name: 'USER_NAME', desc: '用户昵称', example: '这是用户昵称' },
  { name: 'USER_SCREEN_NAME', desc: '用户名', example: 'userscreenname' },
  { name: 'MEDIA_ID', desc: '媒体 ID', example: '1748695771262889984' },
  { name: 'MEDIA_WIDTH', desc: '媒体宽度', example: '1323' },
  { name: 'MEDIA_HEIGHT', desc: '媒体高度', example: '1136' },
  { name: 'MEDIA_INDEX', desc: '推文内媒体序号（从 1）', example: '1' },
  { name: 'CONTENT', desc: '推文内容（,t=16 截断字数）', example: '这里是推文内容，这里是推文内容。' },
  { name: 'MEDIA_TYPE', desc: '媒体类型', example: 'photo' },
  { name: 'TAGS', desc: '推文话题标签', example: '标签1,标签2' },
  { name: 'EXT', desc: '扩展名（含点）', example: '.jpg' }
]

/** 模板预览用示例数据（与 x-spider 的 EXAMPLE_* 一致） */
export const EXAMPLE_NAMING_VARS: NamingVars = {
  postId: '1145141919810',
  postTime: new Date(2024, 0, 20, 16, 15, 36),
  userId: '1145141919',
  userName: '这是用户昵称',
  userScreenName: 'userscreenname',
  mediaId: '1748695771262889984',
  mediaWidth: 1323,
  mediaHeight: 1136,
  mediaIndex: 1,
  content: '这里是推文内容，这里是推文内容，这里是推文内容。',
  mediaType: 'photo',
  ext: 'jpg',
  tags: ['标签1', '标签2']
}

/** Windows 文件名保留字符（替换为 !，与 x-spider 的 unicodeFilenamify 一致） */
const RESERVED_CHAR_RE = /[<>:"/\\|?*\u0000-\u001f]/
const WIN_RESERVED_NAME_RE = /^(con|prn|aux|nul|com\d|lpt\d)$/i

/** 按 Unicode 码点截断字符串（处理 emoji 等代理对） */
export function unicodeTruncate(s: string, max: number): string {
  const chars = Array.from(s || '')
  if (chars.length <= max) return chars.join('')
  return chars.slice(0, max).join('')
}

/** 清洗文件名片段：保留字符替换为 !，Windows 保留名追加 !（对齐 x-spider） */
export function filenamifySegment(s: string): string {
  if (WIN_RESERVED_NAME_RE.test(s)) return `${s}!`
  return Array.from(s || '')
    .map((ch) => (RESERVED_CHAR_RE.test(ch) ? '!' : ch))
    .join('')
}

/** 路径安全兜底：去尾部点/空格、限长、空值回退 */
export function sanitizeNameSegment(s: string, fallback = 'unknown'): string {
  let out = (s || '').replace(/[. ]+$/g, '').trim()
  if (out.length > 120) out = unicodeTruncate(out, 120)
  if (!out) out = fallback
  return out
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** 格式化推文时间（本地时区）：默认 YYYY-MM-DD HH-mm-ss，d=1 时仅 YYYY-MM-DD */
function formatPostTime(d: Date, dateOnly: boolean): string {
  const ymd = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
  if (dateOnly) return ymd
  return `${ymd} ${pad2(d.getHours())}-${pad2(d.getMinutes())}-${pad2(d.getSeconds())}`
}

type Replacer = (vars: NamingVars, params: Record<string, string>) => string

/** 变量替换表（与 x-spider 的 REPLACER_MAP 对齐） */
const REPLACERS: Record<string, Replacer> = {
  POST_ID: (v) => v.postId || '',
  POST_TIME: (v, p) => (v.postTime ? formatPostTime(v.postTime, p.d === '1') : '未知日期'),
  USER_ID: (v) => v.userId || '',
  USER_NAME: (v) => v.userName || '',
  USER_SCREEN_NAME: (v) => v.userScreenName || '',
  MEDIA_ID: (v) => v.mediaId || '',
  MEDIA_WIDTH: (v) => (v.mediaWidth ? String(v.mediaWidth) : ''),
  MEDIA_HEIGHT: (v) => (v.mediaHeight ? String(v.mediaHeight) : ''),
  MEDIA_INDEX: (v) => String(v.mediaIndex || ''),
  CONTENT: (v, p) => {
    const t = Number(p.t)
    const trim = Number.isFinite(t) && t >= 0 ? Math.floor(t) : 16
    return v.content ? unicodeTruncate(v.content, trim) : ''
  },
  MEDIA_TYPE: (v) => v.mediaType || '',
  TAGS: (v) => (v.tags || []).join(','),
  EXT: (v) => (v.ext ? `.${v.ext}` : '')
}

/** 渲染命名模板：%VAR% 或 %VAR,param=value%（未识别的变量原样保留） */
export function renderTemplate(tpl: string, vars: NamingVars): string {
  if (!tpl) return ''
  return tpl.replace(/%([A-Za-z_]+)((?:,[a-z]=[^%,]*)*)%/g, (raw, name: string, paramsRaw: string) => {
    const replacer = REPLACERS[name.toUpperCase()]
    if (!replacer) return raw
    const params: Record<string, string> = {}
    if (paramsRaw) {
      for (const pair of paramsRaw.slice(1).split(',')) {
        const eq = pair.indexOf('=')
        if (eq > 0) params[pair.slice(0, eq).toLowerCase()] = pair.slice(eq + 1)
      }
    }
    return replacer(vars, params)
  })
}

/** 按模板渲染单个文件名（含 filenamify、扩展名处理与路径安全兜底） */
export function renderFileName(fileNameTemplate: string, vars: NamingVars): string {
  let name = renderTemplate(fileNameTemplate, vars).trim()
  if (!name) name = `${vars.userScreenName} ${vars.postId}-${vars.mediaIndex}`
  // 模板未包含 %EXT% 时自动追加扩展名
  if (!/%EXT%/i.test(fileNameTemplate)) name = `${name}.${vars.ext}`
  return sanitizeNameSegment(filenamifySegment(name), `${vars.postId}_${vars.mediaIndex}.${vars.ext}`)
}

/** 按模板渲染子目录路径片段（支持模板内含分隔符，逐段清理） */
export function renderFolderSegments(folderTemplate: string, vars: NamingVars): string[] {
  if (!folderTemplate || !folderTemplate.trim()) return []
  const raw = renderTemplate(folderTemplate, vars).trim()
  // 模板非空但变量全部缺值时兜底，避免文件散落到下载根目录
  if (!raw) return ['unknown']
  return raw
    .split(/[\\/]+/)
    .map((s) => sanitizeNameSegment(filenamifySegment(s), ''))
    .filter(Boolean)
}

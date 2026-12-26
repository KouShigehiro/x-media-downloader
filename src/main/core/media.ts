/** 媒体解析：图片质量 URL 构建、视频清晰度选择 */
import { ImageQuality, VideoQuality } from '../../shared/types'

export interface VideoVariant {
  bitrate?: number
  content_type: string
  url: string
}

export interface MediaEntity {
  type: 'photo' | 'video' | 'animated_gif'
  id_str?: string
  media_url_https?: string
  original_info?: { width?: number; height?: number }
  video_info?: { variants?: VideoVariant[] }
  media_key?: string
}

export interface ResolvedMedia {
  /** 直接可下载的 URL */
  url: string
  /** 文件扩展名（不含点） */
  ext: string
  /** 媒体类型（用于文件名模板 %MEDIA_TYPE%） */
  kind: 'photo' | 'video' | 'gif'
  /** 媒体 ID（命名模板 %MEDIA_ID%） */
  mediaId: string
  /** 媒体宽度（命名模板 %MEDIA_WIDTH%） */
  width: number
  /** 媒体高度（命名模板 %MEDIA_HEIGHT%） */
  height: number
}

/** 构建图片下载 URL（pbs.twimg.com 支持 name 参数控制清晰度） */
export function buildImageUrl(mediaUrlHttps: string, quality: ImageQuality): { url: string; ext: string } {
  const yesNo = quality === 'orig' ? 'orig' : quality === '4096' ? '4096x4096' : quality
  // 保留原始格式（jpg/png/webp）
  let ext = 'jpg'
  try {
    const u = new URL(mediaUrlHttps)
    const fmt = u.searchParams.get('format')
    if (fmt) ext = fmt.toLowerCase()
  } catch {
    const m = mediaUrlHttps.match(/\.(\w+)(\?|$)/)
    if (m) ext = m[1].toLowerCase()
  }
  const base = mediaUrlHttps.split('?')[0]
  return { url: `${base}?format=${ext}&name=${yesNo}`, ext }
}

/** 解析视频分片 URL 中的分辨率（形如 avc1/1280x720/xxx.mp4） */
export function parseVariantResolution(url: string): { w: number; h: number } | null {
  const m = url.match(/\/(\d{2,5})x(\d{2,5})\//)
  if (!m) return null
  return { w: Number(m[1]), h: Number(m[2]) }
}

const QUALITY_ORDER: Record<VideoQuality, number[]> = {
  best: [],
  '1080': [1920, 1080],
  '720': [1280, 720],
  '480': [854, 480]
}

/** 从 variants 中按目标清晰度选择最佳的 MP4 直链 */
export function pickVideoVariant(variants: VideoVariant[] | undefined, quality: VideoQuality): VideoVariant | null {
  if (!variants || variants.length === 0) return null
  const mp4s = variants.filter((v) => v.content_type === 'video/mp4' && !v.url.includes('.m3u8'))
  if (mp4s.length === 0) return null

  const withMeta = mp4s.map((v) => ({ v, res: parseVariantResolution(v.url) }))

  if (quality === 'best') {
    // 优先最高码率
    const sorted = [...withMeta].sort((a, b) => (b.v.bitrate || 0) - (a.v.bitrate || 0))
    return sorted[0]?.v || null
  }

  const [targetW, targetH] = QUALITY_ORDER[quality]
  const targetPixels = targetW * targetH
  const acceptable = withMeta
    .filter((m) => m.res && m.res.w * m.res.h <= targetPixels * 1.15)
    .sort((a, b) => b.res!.w * b.res!.h - a.res!.w * a.res!.h)
  if (acceptable.length > 0) return acceptable[0].v
  // 目标清晰度不存在时回退到最高可用
  const sorted = [...withMeta].sort((a, b) => (b.v.bitrate || 0) - (a.v.bitrate || 0))
  return sorted[0]?.v || null
}

/** 将推文媒体实体解析为可下载媒体（含质量选择） */
export function resolveMediaEntity(
  entity: MediaEntity,
  imageQuality: ImageQuality,
  videoQuality: VideoQuality
): ResolvedMedia | null {
  const mediaId = entity.id_str || ''
  const width = entity.original_info?.width || 0
  const height = entity.original_info?.height || 0
  if (entity.type === 'photo' && entity.media_url_https) {
    const { url, ext } = buildImageUrl(entity.media_url_https, imageQuality)
    return { url, ext, kind: 'photo', mediaId, width, height }
  }
  if ((entity.type === 'video' || entity.type === 'animated_gif') && entity.video_info?.variants) {
    const variant = pickVideoVariant(entity.video_info.variants, videoQuality)
    if (!variant) return null
    let w = width
    let h = height
    if (!w || !h) {
      const res = parseVariantResolution(variant.url)
      if (res) {
        w = res.w
        h = res.h
      }
    }
    return {
      url: variant.url,
      ext: 'mp4',
      kind: entity.type === 'animated_gif' ? 'gif' : 'video',
      mediaId,
      width: w,
      height: h
    }
  }
  return null
}

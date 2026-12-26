import { LibraryItem } from '@shared/types'
import { mediaUrl } from '@renderer/lib/format'

interface Props {
  item: LibraryItem
  onOpen?: (item: LibraryItem) => void
  width?: number
}

/** 媒体卡片：图片显示缩略图，视频显示首帧 */
export default function MediaCard({ item, onOpen }: Props): JSX.Element {
  const url = mediaUrl(item.path)
  return (
    <button
      className="media-card focusable card-fit"
      title={item.name}
      onClick={() => onOpen?.(item)}
    >
      {item.type === 'image' ? (
        <img src={url} alt={item.name} loading="lazy" draggable={false} />
      ) : (
        <video src={url} preload="metadata" muted playsInline draggable={false} />
      )}
      <span className="badge-type">{item.type === 'image' ? 'IMG' : 'VIDEO'}</span>
      <span className="media-overlay">
        <span className="media-name">{item.name}</span>
      </span>
    </button>
  )
}

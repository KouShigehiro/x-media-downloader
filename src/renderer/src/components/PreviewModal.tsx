import { LibraryItem } from '@shared/types'
import { mediaUrl, formatBytes, formatTime } from '@renderer/lib/format'
import Modal from './Modal'

interface Props {
  item: LibraryItem
  onClose: () => void
}

export default function PreviewModal({ item, onClose }: Props): JSX.Element {
  return (
    <Modal title={item.name} onClose={onClose} width={1020}>
      <div className="preview-stage">
        {item.type === 'image' ? (
          <img src={mediaUrl(item.path)} alt={item.name} draggable={false} />
        ) : (
          <video src={mediaUrl(item.path)} controls autoPlay playsInline />
        )}
      </div>
      <div className="flex items-center justify-between mt-16 gap-16">
        <div className="dim" style={{ fontSize: 13 }}>
          {item.type === 'image' ? '图片' : '视频'} · {formatBytes(item.size)} · 下载于 {formatTime(item.mtime)}
        </div>
        <div className="flex gap-8">
          <button
            className="btn focusable"
            onClick={() => {
              navigator.clipboard.writeText(item.path)
            }}
          >
            复制路径
          </button>
          <button className="btn primary focusable" onClick={() => window.api.library.reveal(item.path)}>
            打开文件位置
          </button>
        </div>
      </div>
    </Modal>
  )
}

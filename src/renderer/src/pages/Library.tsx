import { useEffect, useMemo, useState } from 'react'
import { LibraryItem } from '@shared/types'
import { useApp } from '@renderer/lib/store'
import MediaCard from '@renderer/components/MediaCard'
import PreviewModal from '@renderer/components/PreviewModal'
import { EmptyState } from '@renderer/components/ui'

type Filter = 'all' | 'image' | 'video'

export default function Library(): JSX.Element {
  const [items, setItems] = useState<LibraryItem[]>([])
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState<Filter>('all')
  const [preview, setPreview] = useState<LibraryItem | null>(null)
  const libraryVersion = useApp((s) => s.libraryVersion)

  const reload = async (): Promise<void> => {
    setLoading(true)
    try {
      const list = await window.api.library.list(600)
      setItems(list)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void reload()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [libraryVersion])

  const filtered = useMemo(() => {
    if (filter === 'all') return items
    return items.filter((i) => i.type === filter)
  }, [items, filter])

  const counts = useMemo(
    () => ({
      all: items.length,
      image: items.filter((i) => i.type === 'image').length,
      video: items.filter((i) => i.type === 'video').length
    }),
    [items]
  )

  return (
    <div className="page">
      <div className="flex items-center justify-between" style={{ marginTop: 20 }}>
        <div>
          <div className="page-title" style={{ margin: 0 }}>
            媒体库
          </div>
          <div className="page-sub" style={{ marginBottom: 0 }}>
            已下载 {counts.all} 个文件 · 图片 {counts.image} · 视频 {counts.video}
          </div>
        </div>
        <div className="flex items-center gap-12">
          <div className="segmented">
            {(
              [
                ['all', `全部 ${counts.all}`],
                ['image', `图片 ${counts.image}`],
                ['video', `视频 ${counts.video}`]
              ] as Array<[Filter, string]>
            ).map(([k, label]) => (
              <button
                key={k}
                className={`seg-item focusable ${filter === k ? 'on' : ''}`}
                onClick={() => setFilter(k)}
              >
                {label}
              </button>
            ))}
          </div>
          <button className="btn focusable" onClick={() => void reload()} disabled={loading}>
            {loading ? '刷新中…' : '刷新'}
          </button>
          <button className="btn focusable" onClick={() => void window.api.library.openFolder()}>
            打开目录
          </button>
        </div>
      </div>

      <div className="mt-24">
        {loading && items.length === 0 ? (
          <div className="flex items-center gap-12 dim" style={{ padding: 40 }}>
            <div className="spinner" />
            正在扫描下载目录…
          </div>
        ) : filtered.length === 0 ? (
          <EmptyState
            icon="🗃"
            title="没有找到媒体文件"
            desc="下载完成的图片与视频会自动出现在这里；也可以打开下载目录确认"
          />
        ) : (
          <div className="media-grid">
            {filtered.map((item) => (
              <MediaCard key={item.path} item={item} onOpen={setPreview} />
            ))}
          </div>
        )}
      </div>

      {preview ? <PreviewModal item={preview} onClose={() => setPreview(null)} /> : null}
    </div>
  )
}

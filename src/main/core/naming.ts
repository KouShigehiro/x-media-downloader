/** 文件命名（主进程侧）：在共享命名引擎基础上拼接完整目标路径 */
import { join } from 'path'
import {
  NamingVars,
  renderFileName,
  renderFolderSegments,
  sanitizeNameSegment
} from '../../shared/naming'

export type { NamingVars }

export interface BuildDestInput {
  downloadDir: string
  folderTemplate: string
  fileNameTemplate: string
  vars: NamingVars
}

/** 根据模板计算最终文件路径（目录聚合 + 命名渲染 + 路径安全处理） */
export function buildDestPath(input: BuildDestInput): string {
  const { downloadDir, folderTemplate, fileNameTemplate, vars } = input
  let dir = downloadDir
  const segments = renderFolderSegments(folderTemplate, vars)
  if (segments.length > 0) dir = join(downloadDir, ...segments)
  const name = renderFileName(fileNameTemplate, vars)
  return join(dir, sanitizeNameSegment(name, `${vars.postId}_${vars.mediaIndex}.${vars.ext}`))
}

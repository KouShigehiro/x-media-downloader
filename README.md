# X Media Downloader

X（推特）媒体批量下载器，**Electron + React 18 + TypeScript**，Apple TV 风格界面。

## 功能

- 账号鉴权、用户媒体 / 关注列表 / 搜索 / 时间线拉取
- 批量媒体下载任务队列，HLS 与直播源探测
- HTTP / SOCKS 代理支持，命名规则与导出
- 本地媒体库与任务管理

## 结构

| 目录 | 说明 |
| --- | --- |
| `src/main` | Electron 主进程：鉴权、下载器、端点、任务管理、代理、xlsx 导出 |
| `src/preload` | 预加载脚本 |
| `src/renderer` | React 界面：页面、组件、状态（zustand）与样式 |
| `src/shared` | 主进程与渲染进程共享类型、命名规则 |

## 环境要求

- Node.js 20+
- npm

## 构建与运行

```bash
npm install
npm run dev      # 开发
npm run dist     # 构建并打包（electron-builder）
```

## 许可

MIT © 2026 Kou Shigehiro

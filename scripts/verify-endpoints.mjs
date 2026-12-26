// 端点解析验证工具：实测 x.com 客户端 JS 中 queryId / Bearer 的动态解析逻辑
// 用法：
//   node scripts/verify-endpoints.mjs                 # 匿名验证（预期为 logged-out 页面）
//   node scripts/verify-endpoints.mjs --cookie "auth_token=...; ct0=..."
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: { cookie: { type: 'string' } }, allowPositionals: true })
const COOKIE = values.cookie || process.env.X_COOKIE || ''

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

/* ---------- 1. 拉取首页 HTML（与主进程 resolveFromWeb 相同的逻辑） ---------- */
const res = await fetch('https://x.com/', {
  headers: {
    'user-agent': UA,
    accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    ...(COOKIE ? { cookie: COOKIE } : {})
  }
})
const html = await res.text()
console.log(`[1] x.com HTTP ${res.status} | html=${html.length} | cookie=${COOKIE ? 'yes' : 'no'}`)

/* ---------- 2. 提取脚本（三种构建：x-web / responsive-web / 旧 webpack 内嵌映射） ---------- */
function extractScriptUrls(html) {
  const urls = new Set()
  for (const m of html.matchAll(/https:\/\/[\w.-]+\/x-web\/[\w./-]+\.js/g)) urls.add(m[0])
  for (const m of html.matchAll(/https:\/\/[\w.-]+\/responsive-web\/client-web\/[\w./-]+\.js/g)) urls.add(m[0])
  const legacyMain = html.match(/\/client-web\/main\.([^."']+)\.js/)
  if (legacyMain) urls.add(`https://abs.twimg.com/responsive-web/client-web/main.${legacyMain[1]}.js`)

  const hashMap = new Map()
  for (const m of html.matchAll(/(\d+):"([0-9a-f]{7}|[0-9a-f]{16})"/g)) hashMap.set(m[1], m[2])
  const nameMap = new Map()
  for (const m of html.matchAll(/(\d+):"([^"]+)"/g)) {
    if (!/^(?:[0-9a-f]{7}|[0-9a-f]{16})$/.test(m[2])) nameMap.set(m[1], m[2])
  }
  for (const [id, hash] of hashMap) {
    urls.add(`https://abs.twimg.com/responsive-web/client-web/${nameMap.get(id) || id}.${hash}a.js`)
  }
  return [...urls]
}

const scriptUrls = extractScriptUrls(html)
console.log(`[2] scripts found: ${scriptUrls.length}（直接链接 + 内嵌映射重建）`)
const isLoggedOut = scriptUrls.some((u) => /entry-client-logged-out/.test(u))
if (isLoggedOut) console.log('[2] 检测到 logged-out 构建（未带 Cookie 属预期，登录态请用 --cookie 验证）')
for (const u of scriptUrls.slice(0, 8)) console.log('    ' + u.slice(0, 110))
if (scriptUrls.length > 8) console.log(`    ... 共 ${scriptUrls.length}`)

/* ---------- 3. 下载 chunk 并解析操作映射 ---------- */
const TARGETS = ['UserByScreenName', 'UserMedia', 'UserByRestId', 'SearchTimeline']
const ops = {}
let bearer = ''
const fetched = new Set()
const queue = scriptUrls.filter((u) => !/\/i18n\/|\/icons\/|react-syntax-highlighter/.test(u))

function extractFromJs(js) {
  for (const m of js.matchAll(/queryId\s*:\s*["`]([\w-]+)["`][\s\S]{0,64}?operationName\s*:\s*["`](\w+)["`]/g)) ops[m[2]] = m[1]
  for (const m of js.matchAll(/operationName\s*:\s*["`](\w+)["`][\s\S]{0,64}?queryId\s*:\s*["`]([\w-]+)["`]/g)) ops[m[1]] = m[2]
  for (const m of js.matchAll(
    /params\s*:\s*\{\s*id\s*:\s*["`]([^"`]+)["`][\s\S]{0,240}?name\s*:\s*["`]([\w-]+)["`][\s\S]{0,160}?operationKind\s*:/g
  )) {
    ops[m[2]] = m[1]
  }
  if (!bearer) {
    const b = js.match(/Bearer\s+(A{10,}[A-Za-z0-9%_-]+)/)
    if (b) bearer = b[1]
  }
}

function discoverChunkUrls(js, baseUrl) {
  const found = new Set()
  for (const re of [/(?:from|import)\s*\(?\s*["`']((?:\.{1,2}\/)[^"`']+?\.js)["`']/g, /["`']([A-Za-z0-9._-]+\.js)["`']/g]) {
    for (const m of js.matchAll(re)) {
      try {
        const abs = new URL(m[1], baseUrl).toString()
        if (/\/x-web\/|\/responsive-web\//.test(abs)) found.add(abs)
      } catch {
        /* ignore */
      }
    }
  }
  return [...found]
}

const hasAll = () => TARGETS.every((t) => ops[t])
const MAX = 32
while (queue.length > 0 && fetched.size < MAX && !hasAll()) {
  const batch = queue.splice(0, 8).filter((u) => !fetched.has(u))
  await Promise.all(
    batch.map(async (url) => {
      if (fetched.size >= MAX) return
      fetched.add(url)
      try {
        const r = await fetch(url, { headers: { 'user-agent': UA, referer: 'https://x.com/' } })
        const js = await r.text()
        extractFromJs(js)
        for (const c of discoverChunkUrls(js, url)) if (!fetched.has(c)) queue.push(c)
      } catch {
        /* ignore */
      }
    })
  )
}

console.log(`[3] fetched ${fetched.size} js files | parsed ops total: ${Object.keys(ops).length}`)
for (const t of TARGETS) console.log(`[4] ${t.padEnd(16)} = ${ops[t] || '(not found)'}`)
console.log(`[5] Bearer: ${bearer ? bearer.slice(0, 40) + '...' : '(not found)'}`)

const missing = TARGETS.filter((t) => !ops[t])
if (missing.length === 0) {
  console.log('\nRESULT: PASS - 动态解析可用（可据此更新内置兜底 queryId）')
} else if (!COOKIE) {
  console.log('\nRESULT: SKIP - 未提供 Cookie（匿名会话返回 logged-out 构建，属预期）。')
  console.log('       请用 --cookie "auth_token=...; ct0=..." 重试以验证登录态解析。')
} else {
  console.log(`\nRESULT: FAIL - missing: ${missing.join(', ')}（页面结构可能已变化）`)
  process.exit(1)
}

/**
 * 页面访问地址上下文自动匹配回归测试
 *
 * 运行：node --test scripts/test-page-context.mjs
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { ApiKeyStore } from '../lib/api-keys-store.js'
import { generateApiKeysHtml } from '../lib/api-keys-page.js'
import { registerOpenApiRoutes } from '../lib/openapi.js'
import { HttpRouter } from '../lib/router.js'
import { PAGE_CONTEXT_HEAD_JS } from '../lib/page-theme.js'

const PREFIX = '/api/v1'

function runContextScript(pathname, prefix = PREFIX) {
  const code = PAGE_CONTEXT_HEAD_JS(prefix)
  const window = {}
  const location = { pathname }
  new Function('window', 'location', code)(window, location)
  return window
}

test('页面访问地址上下文自动匹配：从 location.pathname 推导上下文基址', () => {
  let w = runContextScript('/ctx/api/v1/settings/api-keys')
  assert.equal(w.__DSH_CONTEXT__, '/ctx')
  assert.equal(w.__DSH_API_BASE__, '/ctx/api/v1')
  assert.equal(w.__dshApiUrl('/api/v1/docs'), '/ctx/api/v1/docs')
  assert.equal(w.__dshApiUrl('/api/v1'), '/ctx/api/v1')

  w = runContextScript('/a/b/api/v1/docs')
  assert.equal(w.__DSH_CONTEXT__, '/a/b')
  assert.equal(w.__DSH_API_BASE__, '/a/b/api/v1')

  w = runContextScript('/api/v1/docs')
  assert.equal(w.__DSH_CONTEXT__, '')
  assert.equal(w.__DSH_API_BASE__, '/api/v1')

  // 段边界不匹配时不误判（/api/v1extra 不是 /api/v1）
  w = runContextScript('/ctx/api/v1extra/docs')
  assert.equal(w.__DSH_CONTEXT__, '')
  assert.equal(w.__DSH_API_BASE__, '/api/v1')

  // 自定义前缀同样生效
  w = runContextScript('/gw/custom/v2/settings/api-keys', '/custom/v2')
  assert.equal(w.__DSH_CONTEXT__, '/gw')
  assert.equal(w.__DSH_API_BASE__, '/gw/custom/v2')

  // 访问地址里没有路由前缀（如自定义协议 iframe）回落到配置前缀
  w = runContextScript('/settings/api-keys')
  assert.equal(w.__DSH_CONTEXT__, '')
  assert.equal(w.__DSH_API_BASE__, '/api/v1')
})

test('设置页/文档页脚本可解析，页面请求均走上下文基址，且无凭证自动绑定残留', async () => {
  // 1. 设置页：直接渲染 HTML 检查
  const settingsHtml = generateApiKeysHtml({ prefix: PREFIX })
  assert.ok(settingsHtml.includes('__DSH_API_BASE__'))
  assert.ok(settingsHtml.includes('const API_BASE = window.__DSH_API_BASE__ || BASE;'))
  assert.ok(settingsHtml.includes('fetch(API_BASE + path'))
  assert.equal(settingsHtml.includes("fetch(API_BASE + '/system/updates'"), false)
  assert.ok(settingsHtml.includes("fetch(API_BASE + '/onenat-relay/local-token'"))
  assert.equal(settingsHtml.includes('AUTH_CONST'), false)
  // 页头 GitHub/反馈/更新、主 Tab、oneNat 引导条均已隐藏
  for (const kw of ['checkUpdate', 'dlgUpdate', 'id="mainTab-basic"', 'id="mainTab-relay"', 'id="relayBridge"']) {
    assert.equal(settingsHtml.includes(kw), false, `设置页不应包含: ${kw}`)
  }
  for (const m of settingsHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    new Function(m[1])
  }

  // 2. 文档页 / Swagger 参考页：经路由渲染后检查
  const home = await mkdtemp(path.join(tmpdir(), 'dsh-page-context-'))
  const config = { pathPrefix: PREFIX, cors: true, apiKey: '' }
  const store = new ApiKeyStore('', home)
  await store.ensureReady()
  const router = new HttpRouter(config)
  router.setAuthService(store)
  registerOpenApiRoutes(router, config)

  const server = createServer((req, res) => {
    router.dispatch(req, res, PREFIX)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}${PREFIX}`

  try {
    let res = await fetch(base + '/docs')
    assert.equal(res.status, 200)
    const docsHtml = await res.text()
    assert.ok(docsHtml.includes('__DSH_API_BASE__'))
    assert.ok(docsHtml.includes('const API_BASE = window.__DSH_API_BASE__ || API_PREFIX;'))
    assert.ok(docsHtml.includes('fetch(resolveApiUrl(url)'))
    assert.ok(docsHtml.includes("fetch(API_BASE + '/sessions/'"))
    assert.equal(docsHtml.includes('HAS_CONST_API_KEY'), false)
    // 页头 GitHub / 问题反馈 / 检查更新三个按钮及其专属代码已移除
    for (const kw of ['GitHub', '问题反馈', '检查更新', 'btnCheckUpdate', 'checkUpdate', 'dlgUpdate']) {
      assert.equal(docsHtml.includes(kw), false, `/docs 不应包含: ${kw}`)
    }
    // 其余导航按钮保留
    for (const kw of ['在线调试 (Swagger)', '管理 API Key', '查看 OpenAPI JSON']) {
      assert.ok(docsHtml.includes(kw), `/docs 应保留: ${kw}`)
    }
    for (const m of docsHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      new Function(m[1])
    }

    res = await fetch(base + '/docs/reference')
    assert.equal(res.status, 200)
    const refHtml = await res.text()
    assert.ok(refHtml.includes('__DSH_API_BASE__'))
    assert.ok(refHtml.includes('assets/swagger-ui.css'))
    assert.ok(refHtml.includes('spec.servers'))
    for (const m of refHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      new Function(m[1])
    }
  } finally {
    await new Promise((resolve) => server.close(resolve))
    await new Promise((resolve) => setTimeout(resolve, 50))
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

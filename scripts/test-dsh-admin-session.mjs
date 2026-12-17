/**
 * dsh-login 管理员身份自动接入测试
 *
 * 规则：
 *   1) 未安装 dsh-login（无 dshLoginAuth 服务）：管理面保持原有 admin token 机制；
 *   2) 已安装：管理员身份（管理员会话，或外部认证接口判定 isAdmin=true）与
 *      admin token 二者任一即可访问设置页 + /api-keys* 等管理面；
 *      访问不以是否存在本地会话为前提；
 *   3) 设置页：dsh-login 明确判定为已登录非管理员 → 200 展示 Swagger 接口文档；未登录/不可达仍可凭 admin token；
 *   4) 数据面（dsk_ API Key）完全不受影响。
 *
 * 运行：node --test scripts/test-dsh-admin-session.mjs
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { ApiKeyStore } from '../lib/api-keys-store.js'
import { HttpRouter } from '../lib/router.js'
import {
  configureDshAdminAuth,
  configureDshLoginOwnership,
  resetDshAdminAuth,
  checkDshAdmin,
  isDshAdminSessionEnabled,
  recordDshLoginOwnership,
} from '../lib/dsh-login-auth.js'
import { registerSessionRoutes } from '../lib/sessions.js'
import { rejectAdmin, registerApiKeyRoutes } from '../lib/api-keys.js'
import { registerOpenApiRoutes } from '../lib/openapi.js'

const PREFIX = '/api/v1'

async function withTmp(fn) {
  const home = await mkdtemp(path.join(tmpdir(), 'dsh-admin-session-'))
  try { return await fn(home) }
  finally { await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) }
}

/** 造一个最小 req：带指定 headers 与回环 socket */
function req(headers = {}) {
  return { headers, socket: { remoteAddress: '127.0.0.1' } }
}

/** 起一个带 admin 探针路由的服务（内部走 rejectAdmin） */
async function startAdminProbe(store, guardOpts = {}) {
  const router = new HttpRouter({ pathPrefix: PREFIX, cors: true, apiKey: '' })
  router.setAuthService(store)
  router.get('/probe/admin', (rq, res) => { res.statusCode = 200; res.end('OK') }, { auth: 'admin' })
  const server = createServer((rq, res) => {
    // 用与真实路由相同的守卫逻辑包装
    rejectAdmin(rq, res, store, guardOpts).then((blocked) => {
      if (blocked) return
      router.dispatch(rq, res, PREFIX)
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}${PREFIX}`
  const close = () => new Promise((resolve) => server.close(resolve))
  return { base, close }
}

/** 构造一个只按 x-test-session 判身份（含可选异步外部判定）的 dshLoginAuth 服务 */
function testService({ external } = {}) {
  return {
    authenticate(headers) {
      const t = headers['x-test-session']
      if (t === 'admin') return { username: 'root', isAdmin: true }
      if (t === 'user') return { username: 'alice', isAdmin: false }
      return undefined
    },
    ...(external === undefined ? {} : { async resolveIdentity(headers) {
      return external(headers)
    } }),
  }
}

test('未安装 dsh-login：不干预，checkDshAdmin 放行且不标记 authorized', async () => {
  resetDshAdminAuth()
  assert.equal(isDshAdminSessionEnabled(), false)
  const r = await checkDshAdmin(req())
  assert.equal(r.rejected, false)
  assert.equal(r.authorized, false)
})

test('已安装 dsh-login：管理员会话/外部管理员 authorized，非管理员/未登录不直接拒绝', async () => {
  configureDshAdminAuth(() => testService({
    external: (headers) => {
      if (headers['x-external-admin'] === '1') return { username: 'boss', isAdmin: true }
      if (headers['x-external-user'] === '1') return { username: 'bob', isAdmin: false }
      return undefined
    },
  }))
  assert.equal(isDshAdminSessionEnabled(), true)

  const admin = await checkDshAdmin(req({ 'x-test-session': 'admin' }))
  assert.equal(admin.rejected, false)
  assert.equal(admin.authorized, true)

  // 没有本地会话，但外部认证接口判定为管理员：同样放行
  const externalAdmin = await checkDshAdmin(req({ 'x-external-admin': '1' }))
  assert.equal(externalAdmin.rejected, false)
  assert.equal(externalAdmin.authorized, true)

  // 非管理员/未登录：不在这里拒绝，交给调用方（页面 403 / 接口 admin token 兜底）
  const user = await checkDshAdmin(req({ 'x-test-session': 'user' }))
  assert.equal(user.rejected, false)
  assert.equal(user.authorized, false)
  assert.deepEqual(user.identity, { username: 'alice', isAdmin: false })

  const externalUser = await checkDshAdmin(req({ 'x-external-user': '1' }))
  assert.equal(externalUser.rejected, false)
  assert.equal(externalUser.authorized, false)
  assert.deepEqual(externalUser.identity, { username: 'bob', isAdmin: false })

  const anon = await checkDshAdmin(req())
  assert.equal(anon.rejected, false)
  assert.equal(anon.authorized, false)
  assert.equal(anon.identity, undefined)
  resetDshAdminAuth()
})

test('管理面：管理员身份（会话或外部）与 admin token 二者任一即可，且不依赖本地会话', async () => {
  await withTmp(async (home) => {
    const store = new ApiKeyStore('', home)
    await store.ensureReady()
    const adminToken = await store.ensureAdminToken()
    const { base, close } = await startAdminProbe(store)
    try {
      // 场景一：未安装 dsh-login，无 token → 401（走原有 admin token 机制）
      resetDshAdminAuth()
      const noToken = await fetch(base + '/probe/admin')
      assert.equal(noToken.status, 401)
      assert.equal((await noToken.json()).code, 'ADMIN_UNAUTHORIZED')

      // 场景二：安装 dsh-login，管理员会话 → 200，无需 admin token
      configureDshAdminAuth(() => testService({
        external: (headers) => headers['x-external-admin'] === '1'
          ? { username: 'boss', isAdmin: true }
          : undefined,
      }))
      const admin = await fetch(base + '/probe/admin', { headers: { 'x-test-session': 'admin' } })
      assert.equal(admin.status, 200)

      // 场景三：无本地会话，外部认证接口判定管理员 → 200，无需 admin token
      const externalAdmin = await fetch(base + '/probe/admin', { headers: { 'x-external-admin': '1' } })
      assert.equal(externalAdmin.status, 200)

      // 场景四：非管理员且无 admin token → 401 ADMIN_UNAUTHORIZED（token 兜底，不再 403）
      const user = await fetch(base + '/probe/admin', { headers: { 'x-test-session': 'user' } })
      assert.equal(user.status, 401)
      assert.equal((await user.json()).code, 'ADMIN_UNAUTHORIZED')

      // 场景五：未登录且无 admin token → 401 ADMIN_UNAUTHORIZED
      const anon = await fetch(base + '/probe/admin')
      assert.equal(anon.status, 401)
      assert.equal((await anon.json()).code, 'ADMIN_UNAUTHORIZED')

      // 场景六：无会话 + 普通用户，但带正确 admin token → 200（不看是否有会话/角色）
      const userWithToken = await fetch(base + '/probe/admin', {
        headers: { 'x-test-session': 'user', authorization: `Bearer ${adminToken}` },
      })
      assert.equal(userWithToken.status, 200)
      const anonWithToken = await fetch(base + '/probe/admin', {
        headers: { authorization: `Bearer ${adminToken}` },
      })
      assert.equal(anonWithToken.status, 200)

      // 场景七：错误 admin token + 非管理员 → 401
      const badToken = await fetch(base + '/probe/admin', {
        headers: { 'x-test-session': 'user', authorization: 'Bearer wrong-token' },
      })
      assert.equal(badToken.status, 401)
    } finally {
      resetDshAdminAuth()
      await close()
    }
  })
})

test('设置页：安装 dsh-login 时注入 dshAdminSession 标志，未安装时不注入', async () => {
  const { generateApiKeysHtml } = await import('../lib/api-keys-page.js')
  const withFlag = generateApiKeysHtml({ prefix: PREFIX, dshAdminSession: true })
  assert.ok(withFlag.includes('const DSH_ADMIN_SESSION = true;'))
  assert.ok(withFlag.includes('let AUTHED = DSH_ADMIN_SESSION;'))
  const withoutFlag = generateApiKeysHtml({ prefix: PREFIX })
  assert.ok(withoutFlag.includes('const DSH_ADMIN_SESSION = false;'))
})

test('加载顺序：apply 时服务未就绪、请求时才可用，惰性 resolver 仍能生效', async () => {
  await withTmp(async (home) => {
    const store = new ApiKeyStore('', home)
    await store.ensureReady()
    const adminToken = await store.ensureAdminToken()
    const { base, close } = await startAdminProbe(store)
    try {
      // 模拟 cordis 加载顺序：configure 时 ctx.get('dshLoginAuth') 还是 undefined，
      // 直到请求到达时 dsh-login 才 provide 服务。resolver 每次重新读取，必须能生效。
      let serviceReady = false
      configureDshAdminAuth(() => {
        if (!serviceReady) return undefined
        return testService()
      })

      // 服务就绪前：没有管理员身份概念，走原 admin token 机制 → 401 ADMIN_UNAUTHORIZED
      const before = await fetch(base + '/probe/admin')
      assert.equal(before.status, 401)
      assert.equal((await before.json()).code, 'ADMIN_UNAUTHORIZED')

      // 服务就绪后：无需重启/重新 configure，管理员会话立即放行
      serviceReady = true
      const admin = await fetch(base + '/probe/admin', { headers: { 'x-test-session': 'admin' } })
      assert.equal(admin.status, 200, '惰性 resolver 应在服务就绪后放行管理员身份')

      // 非管理员此时回退到 admin token 校验 → 401 ADMIN_UNAUTHORIZED
      const user = await fetch(base + '/probe/admin', { headers: { 'x-test-session': 'user' } })
      assert.equal(user.status, 401)
      assert.equal((await user.json()).code, 'ADMIN_UNAUTHORIZED')

      // 非管理员带正确 admin token 仍可访问
      const userWithToken = await fetch(base + '/probe/admin', {
        headers: { 'x-test-session': 'user', authorization: `Bearer ${adminToken}` },
      })
      assert.equal(userWithToken.status, 200)
    } finally {
      resetDshAdminAuth()
      await close()
    }
  })
})

test('数据面不受 dsh-login 开关影响：未配置凭证仍默认 401', async () => {
  await withTmp(async (home) => {
    const store = new ApiKeyStore('', home)
    await store.ensureReady()
    const router = new HttpRouter({ pathPrefix: PREFIX, cors: true, apiKey: '' })
    router.setAuthService(store)
    router.get('/probe/data', (_rq, res) => { res.statusCode = 200; res.end('OK') }, { auth: 'data' })
    const server = createServer((rq, res) => router.dispatch(rq, res, PREFIX))
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const base = `http://127.0.0.1:${server.address().port}${PREFIX}`
    try {
      configureDshAdminAuth(() => testService())
      assert.equal((await fetch(base + '/probe/data')).status, 401, '数据面不应被管理员身份放行')
    } finally {
      resetDshAdminAuth()
      await new Promise((resolve) => server.close(resolve))
    }
  })
})

/** 起一个注册了设置页与管理路由的服务 */
async function startSettingsProbe(store) {
  const router = new HttpRouter({ pathPrefix: PREFIX, cors: true, apiKey: '' })
  router.setAuthService(store)
  registerApiKeyRoutes(router, { pathPrefix: PREFIX, adminRemoteAccess: true, standalonePort: 0 }, store)
  registerOpenApiRoutes(router, { pathPrefix: PREFIX, apiKey: '' })
  const server = createServer((rq, res) => router.dispatch(rq, res, PREFIX))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}${PREFIX}`
  const close = () => new Promise((resolve) => server.close(resolve))
  return { base, close }
}

test('设置页：已登录非管理员展示 Swagger；管理员/未登录行为不变', async () => {
  await withTmp(async (home) => {
    const store = new ApiKeyStore('', home)
    await store.ensureReady()
    const { base, close } = await startSettingsProbe(store)
    try {
      resetDshAdminAuth()
      // 未安装 dsh-login：照常返回页面壳（admin token 门）
      const noLogin = await fetch(base + '/settings/api-keys')
      assert.equal(noLogin.status, 200)
      assert.ok((await noLogin.text()).includes('保存并进入'))

      configureDshAdminAuth(() => testService({
        external: (headers) => {
          if (headers['x-external-admin'] === '1') return { username: 'boss', isAdmin: true }
          if (headers['x-external-user'] === '1') return { username: 'bob', isAdmin: false }
          return undefined
        },
      }))

      // 管理员会话：200，注入 DSH_ADMIN_SESSION=true
      const admin = await fetch(base + '/settings/api-keys', { headers: { 'x-test-session': 'admin' } })
      assert.equal(admin.status, 200)
      assert.ok((await admin.text()).includes('const DSH_ADMIN_SESSION = true;'))

      // 外部管理员：200
      const externalAdmin = await fetch(base + '/settings/api-keys', { headers: { 'x-external-admin': '1' } })
      assert.equal(externalAdmin.status, 200)
      assert.ok((await externalAdmin.text()).includes('const DSH_ADMIN_SESSION = true;'))

      // 本地非管理员：200 展示 Swagger 接口文档（不展示 admin token 门/管理页）
      const user = await fetch(base + '/settings/api-keys', { headers: { 'x-test-session': 'user' } })
      assert.equal(user.status, 200)
      const userHtml = await user.text()
      assert.ok(userHtml.includes('id="swagger-ui"'))
      assert.ok(userHtml.includes('SwaggerUIBundle'))
      assert.ok(userHtml.includes('../docs/assets/swagger-ui-bundle.js'))
      assert.ok(!userHtml.includes('保存并进入'))
      assert.ok(!userHtml.includes('返回 API Key 管理'))

      // 外部非管理员：同样展示 Swagger
      const externalUser = await fetch(base + '/settings/api-keys', { headers: { 'x-external-user': '1' } })
      assert.equal(externalUser.status, 200)
      assert.ok((await externalUser.text()).includes('id="swagger-ui"'))

      // 带 embed=1 的非管理员：仍是 Swagger 且不显示返回管理页入口
      const embedded = await fetch(base + '/settings/api-keys?embed=1', { headers: { 'x-test-session': 'user' } })
      assert.equal(embedded.status, 200)
      const embeddedHtml = await embedded.text()
      assert.ok(embeddedHtml.includes('id="swagger-ui"'))
      assert.ok(!embeddedHtml.includes('返回 API Key 管理'))

      // 未登录：200，仍保留 admin token 门
      const anon = await fetch(base + '/settings/api-keys')
      assert.equal(anon.status, 200)
      assert.ok((await anon.text()).includes('保存并进入'))

      // 本地非管理员 + 外部判定为管理员：外部结果是事实来源 → 200
      const upgraded = await fetch(base + '/settings/api-keys', {
        headers: { 'x-test-session': 'user', 'x-external-admin': '1' },
      })
      assert.equal(upgraded.status, 200)
      resetDshAdminAuth()
    } finally {
      resetDshAdminAuth()
      await close()
    }
  })
})

test('设置页：外部接口不可达时不误伤，未登录仍可走 admin token 门', async () => {
  await withTmp(async (home) => {
    const store = new ApiKeyStore('', home)
    await store.ensureReady()
    const { base, close } = await startSettingsProbe(store)
    try {
      configureDshAdminAuth(() => ({
        authenticate() { return undefined },
        async resolveIdentity() { throw new Error('external auth unreachable') },
      }))
      const res = await fetch(base + '/settings/api-keys')
      assert.equal(res.status, 200)
      assert.ok((await res.text()).includes('保存并进入'))
    } finally {
      resetDshAdminAuth()
      await close()
    }
  })
})

test('Swagger 文档页：/docs/reference 仍保留返回管理页入口与自托管资产路径', async () => {
  await withTmp(async (home) => {
    const store = new ApiKeyStore('', home)
    await store.ensureReady()
    const { base, close } = await startSettingsProbe(store)
    try {
      const res = await fetch(base + '/docs/reference')
      assert.equal(res.status, 200)
      const html = await res.text()
      assert.ok(html.includes('返回 API Key 管理'))
      assert.ok(html.includes('../docs/assets/swagger-ui.css'))
      assert.ok(html.includes('../docs/assets/swagger-ui-bundle.js'))
    } finally {
      await close()
    }
  })
})

test('ownership 补记：webapi 创建的会话按请求登录用户登记，未登录/未安装时静默跳过', async () => {
  const recorded = []
  const ownership = { record(id, username) { recorded.push([id, username]) } }

  resetDshAdminAuth()
  await recordDshLoginOwnership(req({ 'x-test-session': 'user' }), 'session-no-service')
  assert.deepEqual(recorded, [])

  configureDshAdminAuth(() => testService())
  await recordDshLoginOwnership(req({ 'x-test-session': 'user' }), 'session-no-ownership')
  assert.deepEqual(recorded, [])

  configureDshLoginOwnership(() => ownership)
  await recordDshLoginOwnership(req({ 'x-test-session': 'user' }), 'session-alice')
  await recordDshLoginOwnership(req({ 'x-test-session': 'admin' }), 'session-root')
  await recordDshLoginOwnership(req(), 'session-anon')
  assert.deepEqual(recorded, [
    ['session-alice', 'alice'],
    ['session-root', 'root'],
  ])

  // POST /sessions 建会话后自动补记到请求用户名下
  recorded.length = 0
  const controller = {
    async create(input) { return { sessionId: input.sessionId } },
  }
  const router = new HttpRouter({ cors: false, apiKey: '' })
  registerSessionRoutes({ get: key => key === 'sessionController' ? controller : undefined }, router, {})
  const server = createServer((rq, res) => {
    router.dispatch(rq, res, '').catch(error => { res.statusCode = 500; res.end(String(error)) })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const created = await fetch(base + '/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-session': 'user' },
      body: JSON.stringify({ title: 'from-webapi', workspaceId: 'ws-visitor' }),
    })
    assert.equal(created.status, 201)
    const json = await created.json()
    assert.deepEqual(recorded, [[json.data.sessionId, 'alice']])

    recorded.length = 0
    const anon = await fetch(base + '/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'anon' }),
    })
    assert.equal(anon.status, 201)
    assert.deepEqual(recorded, [])
  } finally {
    resetDshAdminAuth()
    await new Promise((resolve) => server.close(resolve))
  }
})

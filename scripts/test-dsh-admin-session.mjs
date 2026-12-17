/**
 * dsh-login 管理员会话自动接入测试
 *
 * 规则：
 *   1) 未安装 dsh-login（无 dshLoginAuth 服务）：管理面保持原有 admin token 机制；
 *   2) 已安装：仅 isAdmin=true 的 DSH 会话能进管理面（设置页 + /api-keys* 等），
 *      未登录 401、非管理员 403，管理员会话无需再粘贴 admin token；
 *   3) 数据面（dsk_ API Key）完全不受影响。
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
  resetDshAdminAuth,
  checkDshAdmin,
  isDshAdminSessionEnabled,
  DSH_ADMIN_SESSION_REQUIRED,
} from '../lib/dsh-login-auth.js'
import { rejectAdmin } from '../lib/api-keys.js'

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

test('未安装 dsh-login：不干预，checkDshAdmin 放行且不标记 authorized', () => {
  resetDshAdminAuth()
  assert.equal(isDshAdminSessionEnabled(), false)
  const r = checkDshAdmin(req())
  assert.equal(r.rejected, false)
  assert.equal(r.authorized, false)
})

test('已安装 dsh-login：管理员会话 authorized、非管理员/未登录被拒', () => {
  configureDshAdminAuth((headers) => {
    const t = headers['x-test-session']
    if (t === 'admin') return { username: 'root', isAdmin: true }
    if (t === 'user') return { username: 'alice', isAdmin: false }
    return undefined
  })
  assert.equal(isDshAdminSessionEnabled(), true)

  const admin = checkDshAdmin(req({ 'x-test-session': 'admin' }))
  assert.equal(admin.rejected, false)
  assert.equal(admin.authorized, true)

  const user = checkDshAdmin(req({ 'x-test-session': 'user' }))
  assert.equal(user.rejected, true)
  assert.equal(user.status, 403)

  const anon = checkDshAdmin(req())
  assert.equal(anon.rejected, true)
  assert.equal(anon.status, 401)
  resetDshAdminAuth()
})

test('管理面：未安装时仍靠 admin token，安装后管理员会话可免 token 访问', async () => {
  await withTmp(async (home) => {
    const store = new ApiKeyStore('', home)
    await store.ensureReady()
    const { base, close } = await startAdminProbe(store)
    try {
      // 场景一：未安装 dsh-login，无 token → 401（走原有 admin token 机制）
      resetDshAdminAuth()
      const noToken = await fetch(base + '/probe/admin')
      assert.equal(noToken.status, 401)
      assert.equal((await noToken.json()).code, 'ADMIN_UNAUTHORIZED')

      // 场景二：安装 dsh-login，管理员会话 → 200，无需 admin token
      configureDshAdminAuth((headers) => {
        if (headers['x-test-session'] === 'admin') return { username: 'root', isAdmin: true }
        if (headers['x-test-session'] === 'user') return { username: 'alice', isAdmin: false }
        return undefined
      })
      const admin = await fetch(base + '/probe/admin', { headers: { 'x-test-session': 'admin' } })
      assert.equal(admin.status, 200)

      // 场景三：非管理员 → 403，错误码明确
      const user = await fetch(base + '/probe/admin', { headers: { 'x-test-session': 'user' } })
      assert.equal(user.status, 403)
      assert.equal((await user.json()).code, DSH_ADMIN_SESSION_REQUIRED)

      // 场景四：未登录 → 401
      const anon = await fetch(base + '/probe/admin')
      assert.equal(anon.status, 401)
      assert.equal((await anon.json()).code, DSH_ADMIN_SESSION_REQUIRED)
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
      configureDshAdminAuth(() => ({ username: 'root', isAdmin: true }))
      assert.equal((await fetch(base + '/probe/data')).status, 401, '数据面不应被管理员会话放行')
    } finally {
      resetDshAdminAuth()
      await new Promise((resolve) => server.close(resolve))
    }
  })
})

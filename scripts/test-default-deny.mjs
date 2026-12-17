/**
 * 默认拒绝鉴权策略回归测试（default-deny）
 *
 * 规则：未配置任何凭证时数据面一律 401；放行必须显式——
 *   1) 启动配置 allowAnonymous === true；
 *   2) 设置页显式关闭鉴权（PUT /api-keys/auth enabled:false，带确认）。
 * config.apiKey 非空时强制鉴权不可放松；降级/未就绪 fail-closed。
 *
 * 运行：node --test scripts/test-default-deny.mjs
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { ApiKeyStore } from '../lib/api-keys-store.js'
import { HttpRouter } from '../lib/router.js'

const PREFIX = '/api/v1'

async function withTmp(fn) {
  const home = await mkdtemp(path.join(tmpdir(), 'dsh-default-deny-'))
  try { return await fn(home) }
  finally { await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) }
}

/** 起一个带 data/public 探针路由的服务 */
async function startProbe(store, config = {}) {
  const router = new HttpRouter({ pathPrefix: PREFIX, cors: true, apiKey: '', ...config })
  router.setAuthService(store)
  router.get('/probe/data', (_req, res) => { res.statusCode = 200; res.end('OK') }, { auth: 'data' })
  router.get('/probe/public', (_req, res) => { res.statusCode = 200; res.end('OK') }, { auth: 'public' })
  const server = createServer((req, res) => router.dispatch(req, res, PREFIX))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}${PREFIX}`
  const close = () => new Promise((resolve) => server.close(resolve))
  return { base, close }
}

test('全新未配置（authEnabledFlag=null、无 Key）：默认拒绝，数据面 401、public 仍 200', async () => {
  await withTmp(async (home) => {
    const store = new ApiKeyStore('', home)
    await store.ensureReady()
    assert.equal(store.isEnforced(), true, '未配置时 isEnforced 应为 true')

    const { base, close } = await startProbe(store)
    try {
      const data = await fetch(base + '/probe/data')
      assert.equal(data.status, 401, '匿名数据面请求应被拒绝')
      const body = await data.json()
      assert.equal(body.code, 'UNAUTHORIZED')

      const pub = await fetch(base + '/probe/public')
      assert.equal(pub.status, 200, 'public 路由不受影响')
    } finally {
      await close()
    }
  })
})

test('启动配置 allowAnonymous=true：未配置凭证也放行数据面', async () => {
  await withTmp(async (home) => {
    const store = new ApiKeyStore('', home, { allowAnonymous: true })
    await store.ensureReady()
    assert.equal(store.isEnforced(), false)

    const { base, close } = await startProbe(store, { allowAnonymous: true })
    try {
      assert.equal((await fetch(base + '/probe/data')).status, 200)
    } finally {
      await close()
    }
  })
})

test('页面显式关闭鉴权（authEnabledFlag=false）：放行数据面', async () => {
  await withTmp(async (home) => {
    const store = new ApiKeyStore('', home)
    await store.ensureReady()
    assert.equal(store.isEnforced(), true, '关闭前应默认拒绝')
    await store.setAuthEnabled(false)
    assert.equal(store.isEnforced(), false, '显式关闭后应放行')

    const { base, close } = await startProbe(store)
    try {
      assert.equal((await fetch(base + '/probe/data')).status, 200)
    } finally {
      await close()
    }
  })
})

test('生成 Key 且开启鉴权：无 Key 401、有效 Key 200、错误 Key 401', async () => {
  await withTmp(async (home) => {
    const store = new ApiKeyStore('', home)
    await store.ensureReady()
    await store.create({ name: 'probe', plaintext: 'dsk_testkey0123456789abcdef' })
    await store.setAuthEnabled(true)
    assert.equal(store.isEnforced(), true)

    const { base, close } = await startProbe(store)
    try {
      assert.equal((await fetch(base + '/probe/data')).status, 401)
      const ok = await fetch(base + '/probe/data', { headers: { Authorization: 'Bearer dsk_testkey0123456789abcdef' } })
      assert.equal(ok.status, 200)
      const bad = await fetch(base + '/probe/data', { headers: { 'X-API-Key': 'wrong' } })
      assert.equal(bad.status, 401)
    } finally {
      await close()
    }
  })
})

test('config.apiKey 非空：强制鉴权，allowAnonymous 也不能放松', async () => {
  await withTmp(async (home) => {
    const store = new ApiKeyStore('cfgkey1234567890', home, { allowAnonymous: true })
    await store.ensureReady()
    assert.equal(store.isEnforced(), true, 'config.apiKey 是权威，allowAnonymous 不可放松')

    const { base, close } = await startProbe(store, { allowAnonymous: true, apiKey: 'cfgkey1234567890' })
    try {
      assert.equal((await fetch(base + '/probe/data')).status, 401)
      const ok = await fetch(base + '/probe/data', { headers: { Authorization: 'Bearer cfgkey1234567890' } })
      assert.equal(ok.status, 200)
    } finally {
      await close()
    }
  })
})

#!/usr/bin/env node
/**
 * POST /sessions 建会话时直接发送首条消息的回归测试。
 *
 * 覆盖：
 * 1. prompt 为空/未传：不发送消息，响应不带 data.prompt；
 * 2. wait 默认 false：只提交消息（agent.followup），立即返回 201，data.prompt = { sent:true, waited:false }；
 * 3. wait=true：等待首轮结束，响应带模型回复内容，data.prompt = { sent:true, waited:true, content }；
 * 4. 消息提交失败（resolveAgent 报错）：会话仍创建成功，201 + data.prompt.sent=false + error；
 * 5. 非法 prompt / wait 类型：400，不创建会话；
 * 6. OpenAPI 文档中包含 prompt / wait 字段。
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { HttpRouter } from '../lib/router.js'
import { registerSessionRoutes } from '../lib/sessions.js'
import { registerStreamingRoutes } from '../lib/streaming.js'
import { generateOpenApiSpec } from '../lib/openapi.js'

function makeCtx(controller, { autoReply = true, resolveError = false } = {}) {
  const listeners = new Map()
  const ctx = {
    listeners,
    get(key) {
      if (key === 'sessionController') return controller
      return undefined
    },
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set())
      listeners.get(name).add(fn)
      return () => listeners.get(name)?.delete(fn)
    },
    emit(name, ...args) {
      for (const fn of [...(listeners.get(name) ?? [])]) fn(...args)
    },
  }
  return ctx
}

async function fixture(t, options = {}) {
  const counters = { created: [], followups: [], resolved: [] }
  let autoReply = options.autoReply !== false
  let resolveError = options.resolveError === true
  const ctxRef = {}
  const controller = {
    async create(input) {
      counters.created.push(input)
      return { sessionId: input.sessionId }
    },
    async rename(input) { return { title: input.title } },
    async resolveAgent(sessionId) {
      counters.resolved.push(sessionId)
      if (resolveError) return { error: { message: 'agent unavailable' } }
      return {
        agent: {
          followup(message) {
            counters.followups.push({ sessionId, message })
            if (!autoReply) return
            setTimeout(() => {
              const session = { id: sessionId }
              const ctx = ctxRef.current
              ctx.emit('session/event', session, { type: 'turn/start', seq: 1, data: { turn: 1 } })
              ctx.emit('session/event', session, {
                type: 'assistant/message',
                seq: 2,
                data: { message: { content: [{ type: 'text', text: 'pong' }] } },
              })
              ctx.emit('session/event', session, { type: 'turn/end', seq: 3, data: { turn: 1, reason: 'completed' } })
            }, 10)
          },
        },
      }
    },
  }
  const ctx = makeCtx(controller, options)
  ctxRef.current = ctx
  const router = new HttpRouter({ cors: false, apiKey: '' })
  registerSessionRoutes(ctx, router, {})
  registerStreamingRoutes(ctx, router)
  const server = http.createServer((req, res) => {
    router.dispatch(req, res, '').catch((error) => { res.statusCode = 500; res.end(String(error)) })
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  t.after(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })
  const base = `http://127.0.0.1:${server.address().port}`
  async function create(body) {
    const response = await fetch(base + '/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    })
    return { status: response.status, body: await response.json() }
  }
  return { counters, create, setResolveError(v) { resolveError = v }, setAutoReply(v) { autoReply = v } }
}

test('未传 prompt：行为不变，不触发消息提交', async (t) => {
  const f = await fixture(t)
  const res = await f.create({ workspaceId: 'ws-1', title: 'plain' })
  assert.equal(res.status, 201)
  assert.equal(res.body.data.sessionId.startsWith('session-'), true)
  assert.equal(res.body.data.prompt, undefined)
  assert.equal(f.counters.created.length, 1)
  assert.equal(f.counters.followups.length, 0)
})

test('空串 prompt 视为不发送', async (t) => {
  const f = await fixture(t)
  const res = await f.create({ prompt: '   ' })
  assert.equal(res.status, 201)
  assert.equal(res.body.data.prompt, undefined)
  assert.equal(f.counters.followups.length, 0)
})

test('prompt + 默认 wait=false：提交消息后立即返回 201', async (t) => {
  const f = await fixture(t, { autoReply: false })
  const res = await f.create({ workspaceId: 'ws-1', prompt: '你好' })
  assert.equal(res.status, 201)
  assert.deepEqual(res.body.data.prompt, { sent: true, waited: false })
  assert.equal(f.counters.followups.length, 1)
  const msg = f.counters.followups[0].message
  assert.equal(msg.role, 'user')
  assert.deepEqual(msg.content, [{ type: 'text', text: '你好' }])
  assert.equal(f.counters.followups[0].sessionId, res.body.data.sessionId)
})

test('prompt + wait=true：等待首轮结束并返回回复内容', async (t) => {
  const f = await fixture(t)
  const res = await f.create({ prompt: 'ping', wait: true })
  assert.equal(res.status, 201)
  assert.equal(res.body.data.prompt.sent, true)
  assert.equal(res.body.data.prompt.waited, true)
  assert.equal(res.body.data.prompt.content, 'pong')
  assert.equal(res.body.data.prompt.error, undefined)
})

test('消息提交失败：会话仍创建成功，prompt.sent=false 且带 error', async (t) => {
  const f = await fixture(t, { resolveError: true })
  const res = await f.create({ prompt: 'hello' })
  assert.equal(res.status, 201)
  assert.equal(res.body.data.sessionId.startsWith('session-'), true)
  assert.equal(res.body.data.prompt.sent, false)
  assert.match(res.body.data.prompt.error, /agent unavailable/)
})

test('非法 prompt / wait 类型：400 且不创建会话', async (t) => {
  const f = await fixture(t)
  const badPrompt = await f.create({ prompt: 42 })
  assert.equal(badPrompt.status, 400)
  assert.equal(badPrompt.body.code, 'BAD_REQUEST')
  const badWait = await f.create({ prompt: 'hi', wait: 'yes' })
  assert.equal(badWait.status, 400)
  assert.equal(f.counters.created.length, 0)
})

test('OpenAPI: POST /sessions 暴露 prompt / wait 字段并带参数说明与示例', async () => {
  const spec = generateOpenApiSpec('/api/v1')
  const schema = spec.paths['/sessions'].post.requestBody.content['application/json'].schema
  const props = schema.properties
  assert.equal(props.prompt.type, 'string')
  assert.equal(props.wait.type, 'boolean')
  assert.match(props.prompt.description, /blank/)
  assert.match(props.systemPrompt.description, /不进入 user 消息历史/)
  assert.match(props.appendSystemPrompt.description, /等价别名/)
  assert.match(props.workspaceId.description, /工作区/)
  assert.equal(schema.example.prompt, '你好，只回复 ok')
  assert.equal(schema.example.workspaceId, 'c5b84f14-97c5-4973-a647-a5abbaac12f3')
})

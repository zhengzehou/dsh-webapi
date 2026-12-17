/**
 * 模块增强：声明上游 DSH 未做类型声明、但本插件会订阅的动态事件。
 *
 * `agent/assistant-stream` 由 dsh-agent-loop 在运行时 emit（token 级增量帧），
 * 上游没有把它写进 cordis 的 Events 接口，导致 `ctx.on('agent/assistant-stream', ...)`
 * 被 `keyof Events` 约束拒绝（TS2345）。这里照 DSH 自身 session 包的做法补上声明，
 * 只影响类型检查，不改变任何运行时行为。
 */
import '@deepseek-ai/cordis'

declare module '@deepseek-ai/cordis' {
  interface Events {
    'agent/assistant-stream'(payload: { agent: any; frame: any }): void
  }
}

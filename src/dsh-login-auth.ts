/**
 * dsh-login 管理员身份校验（管理面自动接入）。
 *
 * DSH 宿主安装 dsh-login 后，会提供 cordis 服务 `dshLoginAuth`：
 *   authenticate(headers)      => { username, isAdmin } | undefined   （本地会话）
 *   resolveIdentity(headers)   => Promise<{ username, isAdmin } | undefined>
 *                                 （管理员会话，或实时调外部认证接口，不要求本地会话）
 * 插件启动时探测该服务：存在则自动启用管理员校验，满足任一条件即可访问设置页
 * 与 /api-keys* 等管理接口：
 *   1) 管理员身份（管理员会话，或外部认证接口判定 isAdmin=true）；
 *   2) 携带正确的管理令牌（admin token）。
 * 未安装 dsh-login 时保持原有 admin-token 机制，不需要任何配置开关。
 *
 * 关键点：cordis 按依赖拓扑加载插件，dsh-web-service 并未 inject dshLoginAuth，
 * apply() 执行时 dsh-login 可能尚未 provide 服务。因此这里用「惰性 resolver」——
 * 由 apply() 注入一个读取 ctx.get('dshLoginAuth') 的函数，每次校验时重新读取，
 * 保证请求到达（所有插件已装载）时一定能看到服务，不受加载顺序影响。
 *
 * 管理面访问不以「有没有本地会话」为前提：无会话/非管理员仍可凭 admin token
 * 访问；数据面 dsk_ API Key 调用完全不受影响。插件卸载时 reset 清除全局状态。
 *
 * 设置页准入：dsh-login 明确解析出「已登录的非管理员」时不再展示管理页，
 * 默认展示 Swagger 接口文档；未登录、服务不可用或外部接口不可达时仍返回管理
 * 页面，由 admin token 兜底。
 *
 * 会话/工作区归属（ownership）：dsh-login 通过 `dshLoginOwnership` 服务维护
 * 「资源 id → 用户名」索引，并在 /api bridge 与流式 mux 层按用户名过滤列表。
 * webapi 直接调用宿主内部 API 创建的资源不经过 /api bridge，若不补记 ownership，
 * 普通用户在 GUI 里看不到这些会话。这里提供 recordDshLoginOwnership，复用请求
 * 自带的 dsh_session Cookie 解析登录身份并补记。
 */
import type { IncomingMessage } from 'node:http'

/** dsh-login 解析出的登录身份（与宿主的 LoginIdentity 同构） */
export interface DshLoginIdentity {
  readonly username: string
  readonly isAdmin: boolean
}

/** 宿主 dshLoginAuth 服务的形状（resolveIdentity 可选，兼容旧版 dsh-login） */
export interface DshLoginAuthServiceLike {
  authenticate(headers: IncomingMessage['headers']): DshLoginIdentity | undefined
  resolveIdentity?(headers: IncomingMessage['headers']): Promise<DshLoginIdentity | undefined>
}

/** 宿主 dshLoginAuth.authenticate 的函数签名（兼容导出） */
export type DshLoginAuthenticate = (
  headers: IncomingMessage['headers'],
) => DshLoginIdentity | undefined

/** 惰性解析服务的函数；每次校验时调用，规避插件加载顺序问题 */
export type DshLoginAuthResolver = () => DshLoginAuthServiceLike | undefined

export interface DshAdminCheckResult {
  /** 明确拒绝（保留字段；现语义下不再因无会话/非管理员直接拒绝，交给 admin token 兜底） */
  rejected: boolean
  /** 管理员身份已验证通过，可跳过 admin token；dsh-login 未安装时为 false */
  authorized: boolean
  /** dsh-login 明确解析出的登录身份（含非管理员）；未安装/未登录/不可达时为 undefined */
  identity?: DshLoginIdentity
  status?: number
  error?: string
}

/** 全局错误码（历史保留：管理面不再用它直接拒绝，前端/调用方仍可识别） */
export const DSH_ADMIN_SESSION_REQUIRED = 'DSH_ADMIN_SESSION_REQUIRED'

let resolver: DshLoginAuthResolver | undefined

/** 宿主 dshLoginOwnership 服务的形状（dsh-login 管理的「资源 id → 用户名」索引） */
export interface DshLoginOwnershipServiceLike {
  record(id: string, username: string): void
}

/** 惰性解析 dshLoginOwnership 的函数；每次记录时调用，规避插件加载顺序问题 */
export type DshLoginOwnershipResolver = () => DshLoginOwnershipServiceLike | undefined

let ownershipResolver: DshLoginOwnershipResolver | undefined

/**
 * 由插件 apply() 调用；传入惰性 resolver，每次校验时重新读取 ctx 上的服务。
 * 传 undefined 表示宿主未安装 dsh-login。
 */
export function configureDshAdminAuth(resolve?: DshLoginAuthResolver): void {
  resolver = resolve
}

/** 由插件 apply() 调用；传入惰性 dshLoginOwnership resolver（宿主未安装 dsh-login 时不存在） */
export function configureDshLoginOwnership(resolve?: DshLoginOwnershipResolver): void {
  ownershipResolver = resolve
}

/** 插件卸载时清除，避免进程内残留影响后续装载 */
export function resetDshAdminAuth(): void {
  resolver = undefined
  ownershipResolver = undefined
}

/** 当前可用的 dshLoginAuth 服务（惰性读取，含异常兜底） */
function currentService(): DshLoginAuthServiceLike | undefined {
  if (!resolver) return undefined
  try {
    const service = resolver()
    return service && typeof service.authenticate === 'function' ? service : undefined
  } catch {
    return undefined
  }
}

/** 是否探测到 dsh-login 并启用了管理员校验 */
export function isDshAdminSessionEnabled(): boolean {
  return currentService() !== undefined
}

/**
 * 校验请求是否具备管理员身份：管理员会话，或外部认证接口判定 isAdmin。
 * 未安装 dsh-login、无会话、非管理员或外部接口不可达都返回
 * `{ rejected: false, authorized: false }`，由调用方继续走 admin token 校验。
 * 两者任一通过即放行，不以是否存在本地会话为前提。
 */
export async function resolveDshLoginIdentity(req: IncomingMessage): Promise<DshLoginIdentity | undefined> {
  const service = currentService()
  if (!service) return undefined
  const headers = req.headers
  let local: DshLoginIdentity | undefined
  try {
    local = service.authenticate(headers)
  } catch {
    local = undefined
  }
  if (local?.isAdmin === true) return local
  if (typeof service.resolveIdentity === 'function') {
    try {
      const identity = await service.resolveIdentity(headers)
      if (identity) return identity
    } catch {
      // 外部接口不可达：退回本地会话身份（可能为 undefined）
    }
  }
  return local
}

export async function checkDshAdmin(req: IncomingMessage): Promise<DshAdminCheckResult> {
  const identity = await resolveDshLoginIdentity(req)
  if (identity?.isAdmin === true) return { rejected: false, authorized: true, identity }
  return {
    rejected: false,
    authorized: false,
    ...(identity === undefined ? {} : { identity }),
  }
}

function currentOwnershipService(): DshLoginOwnershipServiceLike | undefined {
  if (!ownershipResolver) return undefined
  try {
    const service = ownershipResolver()
    return service && typeof service.record === 'function' ? service : undefined
  } catch {
    return undefined
  }
}

/**
 * 把 webapi 直接创建的会话/工作区记到当前请求的登录用户名下。
 *
 * 普通用户在 GUI 里只能看到 ownership 索引中属于自己的会话；webapi 在服务端
 * 直接调用 sessionController.create，不经过 /api bridge，dsh-login 的
 * recordOwnershipFromResponse 不会触发，所以这里用请求自带的 Cookie 解析
 * 身份并补记。未登录、未安装 dsh-login 或登记失败都静默跳过，不影响创建结果。
 */
export async function recordDshLoginOwnership(req: IncomingMessage, resourceId: string): Promise<void> {
  if (!resourceId) return
  const ownership = currentOwnershipService()
  if (!ownership) return
  try {
    const identity = await resolveDshLoginIdentity(req)
    if (identity?.username) ownership.record(resourceId, identity.username)
  } catch {
    // 归属登记是 best-effort：失败不影响资源创建
  }
}

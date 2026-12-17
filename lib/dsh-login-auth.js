/** 全局错误码（历史保留：管理面不再用它直接拒绝，前端/调用方仍可识别） */
export const DSH_ADMIN_SESSION_REQUIRED = 'DSH_ADMIN_SESSION_REQUIRED';
let resolver;
let ownershipResolver;
/**
 * 由插件 apply() 调用；传入惰性 resolver，每次校验时重新读取 ctx 上的服务。
 * 传 undefined 表示宿主未安装 dsh-login。
 */
export function configureDshAdminAuth(resolve) {
    resolver = resolve;
}
/** 由插件 apply() 调用；传入惰性 dshLoginOwnership resolver（宿主未安装 dsh-login 时不存在） */
export function configureDshLoginOwnership(resolve) {
    ownershipResolver = resolve;
}
/** 插件卸载时清除，避免进程内残留影响后续装载 */
export function resetDshAdminAuth() {
    resolver = undefined;
    ownershipResolver = undefined;
}
/** 当前可用的 dshLoginAuth 服务（惰性读取，含异常兜底） */
function currentService() {
    if (!resolver)
        return undefined;
    try {
        const service = resolver();
        return service && typeof service.authenticate === 'function' ? service : undefined;
    }
    catch {
        return undefined;
    }
}
/** 是否探测到 dsh-login 并启用了管理员校验 */
export function isDshAdminSessionEnabled() {
    return currentService() !== undefined;
}
/**
 * 校验请求是否具备管理员身份：管理员会话，或外部认证接口判定 isAdmin。
 * 未安装 dsh-login、无会话、非管理员或外部接口不可达都返回
 * `{ rejected: false, authorized: false }`，由调用方继续走 admin token 校验。
 * 两者任一通过即放行，不以是否存在本地会话为前提。
 */
export async function resolveDshLoginIdentity(req) {
    const service = currentService();
    if (!service)
        return undefined;
    const headers = req.headers;
    let local;
    try {
        local = service.authenticate(headers);
    }
    catch {
        local = undefined;
    }
    if (local?.isAdmin === true)
        return local;
    if (typeof service.resolveIdentity === 'function') {
        try {
            const identity = await service.resolveIdentity(headers);
            if (identity)
                return identity;
        }
        catch {
            // 外部接口不可达：退回本地会话身份（可能为 undefined）
        }
    }
    return local;
}
export async function checkDshAdmin(req) {
    const identity = await resolveDshLoginIdentity(req);
    if (identity?.isAdmin === true)
        return { rejected: false, authorized: true, identity };
    return {
        rejected: false,
        authorized: false,
        ...(identity === undefined ? {} : { identity }),
    };
}
//# sourceMappingURL=dsh-login-auth.js.map
function currentOwnershipService() {
    if (!ownershipResolver)
        return undefined;
    try {
        const service = ownershipResolver();
        return service && typeof service.record === 'function' ? service : undefined;
    }
    catch {
        return undefined;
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
export async function recordDshLoginOwnership(req, resourceId) {
    if (!resourceId)
        return;
    const ownership = currentOwnershipService();
    if (!ownership)
        return;
    try {
        const identity = await resolveDshLoginIdentity(req);
        if (identity?.username)
            ownership.record(resourceId, identity.username);
    }
    catch {
        // 归属登记是 best-effort：失败不影响资源创建
    }
}
//# sourceMappingURL=dsh-login-auth.js.map

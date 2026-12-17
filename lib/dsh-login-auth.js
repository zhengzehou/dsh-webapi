/** 全局错误码（历史保留：管理面不再用它直接拒绝，前端/调用方仍可识别） */
export const DSH_ADMIN_SESSION_REQUIRED = 'DSH_ADMIN_SESSION_REQUIRED';
let resolver;
/**
 * 由插件 apply() 调用；传入惰性 resolver，每次校验时重新读取 ctx 上的服务。
 * 传 undefined 表示宿主未安装 dsh-login。
 */
export function configureDshAdminAuth(resolve) {
    resolver = resolve;
}
/** 插件卸载时清除，避免进程内残留影响后续装载 */
export function resetDshAdminAuth() {
    resolver = undefined;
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
export async function checkDshAdmin(req) {
    const service = currentService();
    if (!service)
        return { rejected: false, authorized: false };
    const headers = req.headers;
    try {
        const identity = service.authenticate(headers);
        if (identity?.isAdmin === true)
            return { rejected: false, authorized: true };
    }
    catch {
        // 会话读取异常时继续尝试外部身份判定
    }
    if (typeof service.resolveIdentity === 'function') {
        try {
            const identity = await service.resolveIdentity(headers);
            if (identity?.isAdmin === true)
                return { rejected: false, authorized: true };
        }
        catch {
            // 外部接口不可达：不拦截，交给 admin token 兜底
        }
    }
    return { rejected: false, authorized: false };
}
//# sourceMappingURL=dsh-login-auth.js.map
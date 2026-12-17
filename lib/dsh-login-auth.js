/** 全局错误码：前端可据此给出“请登录管理员账号”的明确提示 */
export const DSH_ADMIN_SESSION_REQUIRED = 'DSH_ADMIN_SESSION_REQUIRED';
let authenticate;
/** 由插件 apply() 调用；传入 authenticate 即启用，传 undefined 表示宿主未安装 dsh-login */
export function configureDshAdminAuth(authenticateFn) {
    authenticate = authenticateFn;
}
/** 插件卸载时清除，避免进程内残留影响后续装载 */
export function resetDshAdminAuth() {
    authenticate = undefined;
}
/** 是否探测到 dsh-login 并启用了管理员会话校验 */
export function isDshAdminSessionEnabled() {
    return typeof authenticate === 'function';
}
/** 校验请求是否来自 dsh-login 管理员会话；未安装 dsh-login 时一律放行（走原有 admin-token 机制） */
export function checkDshAdmin(req) {
    // 未安装 dsh-login：不干预，继续走原有 admin token 机制
    if (!authenticate)
        return { rejected: false, authorized: false };
    const identity = authenticate(req.headers);
    if (!identity) {
        return {
            rejected: true,
            authorized: false,
            status: 401,
            error: '请先登录 DSH 管理员账号。',
        };
    }
    if (identity.isAdmin !== true) {
        return {
            rejected: true,
            authorized: false,
            status: 403,
            error: '仅 DSH 管理员可以访问设置页与管理接口。',
        };
    }
    return { rejected: false, authorized: true };
}
//# sourceMappingURL=dsh-login-auth.js.map
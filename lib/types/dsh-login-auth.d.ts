/**
 * dsh-login 管理员会话校验（管理面自动接入）。
 *
 * DSH 宿主安装 dsh-login 后，会提供 cordis 服务 `dshLoginAuth`：
 *   authenticate(headers) => { username, isAdmin } | undefined
 * 插件启动时探测该服务：存在则自动启用管理员校验，只有 isAdmin === true
 * 的 DSH 登录会话能访问设置页与 /api-keys* 等管理接口；未安装 dsh-login
 * 时保持原有 admin-token 机制，不需要任何配置开关。
 *
 * 数据面 dsk_ API Key 调用完全不受影响。插件卸载时 reset 清除全局状态。
 */
import type { IncomingMessage } from 'node:http';
/** dsh-login 解析出的登录身份（与宿主的 LoginIdentity 同构） */
export interface DshLoginIdentity {
    readonly username: string;
    readonly isAdmin: boolean;
}
/** 宿主 dshLoginAuth.authenticate 的函数签名 */
export type DshLoginAuthenticate = (headers: IncomingMessage['headers']) => DshLoginIdentity | undefined;
export interface DshAdminCheckResult {
    /** 明确拒绝（未登录 / 非管理员） */
    rejected: boolean;
    /** 管理员会话已验证通过，可跳过 admin token；dsh-login 未安装时为 false */
    authorized: boolean;
    status?: number;
    error?: string;
}
/** 全局错误码：前端可据此给出“请登录管理员账号”的明确提示 */
export declare const DSH_ADMIN_SESSION_REQUIRED = "DSH_ADMIN_SESSION_REQUIRED";
/** 由插件 apply() 调用；传入 authenticate 即启用，传 undefined 表示宿主未安装 dsh-login */
export declare function configureDshAdminAuth(authenticateFn?: DshLoginAuthenticate): void;
/** 插件卸载时清除，避免进程内残留影响后续装载 */
export declare function resetDshAdminAuth(): void;
/** 是否探测到 dsh-login 并启用了管理员会话校验 */
export declare function isDshAdminSessionEnabled(): boolean;
/** 校验请求是否来自 dsh-login 管理员会话；未安装 dsh-login 时一律放行（走原有 admin-token 机制） */
export declare function checkDshAdmin(req: IncomingMessage): DshAdminCheckResult;

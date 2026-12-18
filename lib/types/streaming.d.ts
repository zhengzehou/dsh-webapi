/**
 * dsh-web-service - Streaming & Chat API Handlers
 */
import type { Context } from '@deepseek-ai/cordis';
import type { SessionPromptInput } from './types.js';
export declare function registerStreamingRoutes(ctx: Context, router: any): void;
/** 提交 Prompt 到 Session 执行 */
export declare function submitPromptToSession(ctx: Context, sessionId: string, input: SessionPromptInput): Promise<void>;
/** 执行 Prompt 并同步等待完成 */
export declare function executePromptAndWait(ctx: Context, sessionId: string, input: SessionPromptInput): Promise<{
    content: string;
    reasoning?: string;
    toolCalls: any[];
    usage?: Record<string, number>;
}>;
/**
 * 向会话投递一条用户消息（供 POST /sessions 建会话时直接发首条消息复用）。
 * wait=false（默认）只把消息交给 agent 异步处理，立即返回；wait=true 等待本轮结束
 * 并返回回复内容（停滞/错误语义与 POST /sessions/:id/prompt 一致）。
 */
export declare function sendSessionMessage(ctx: Context, sessionId: string, input: SessionPromptInput, options?: {
    wait?: boolean;
}): Promise<{
    content?: string;
    reasoning?: string;
    toolCalls?: any[];
    usage?: Record<string, number>;
}>;

/**
 * dsh-web-service - OpenAPI Spec & Built-in Interactive Web Docs
 */
import type { WebServiceConfig } from './types.js';
export declare function registerOpenApiRoutes(router: any, config: WebServiceConfig): void;
/** OpenAPI 文档结构（宽松声明，供测试与调用方消费；字段细节以实现为准） */
export interface OpenApiSpecDocument {
    openapi: string;
    info: {
        title: string;
        version: string;
        description: string;
    };
    servers: Array<{
        url: string;
        description: string;
    }>;
    security: Array<Record<string, unknown>>;
    components: {
        securitySchemes: Record<string, unknown>;
    };
    paths: Record<string, any>;
}
export declare function generateOpenApiSpec(prefix: string): OpenApiSpecDocument;
/**
 * 在线接口文档与调试（GET /docs/reference）：Swagger UI 渲染 /openapi.json 全量规范，
 * 支持 Authorize 预置凭证 + 每个接口 Try it out 在线调试。
 *
 * 资产**随包自托管**（vendor/swagger-ui → /docs/assets/*），不再依赖公共 CDN，
 * 内网/离线环境同样可打开；资产缺失或脚本异常时降级为指引（openapi.json 或内置 /docs）。
 * 皮肤映射到 HARNESS 设计令牌，明暗跟随 DSH GUI。
 */
export interface ReferencePageOptions {
    /** 隐藏内嵌模式下的「返回 API Key 管理」入口（非管理员默认页直接展示 Swagger 时使用） */
    hideBack?: boolean;
}
export declare function generateReferenceHtml(prefix: string, options?: ReferencePageOptions): string;

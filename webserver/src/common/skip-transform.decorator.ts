import { SetMetadata } from "@nestjs/common";

/** 跳过统一响应包装的元数据键：SSE 等流式接口使用 */
export const SKIP_TRANSFORM = "skip:transform";

/** 标记接口返回原始响应（SSE / 文件下载），不套 { code, message, data, timestamp } */
export const SkipTransform = () => SetMetadata(SKIP_TRANSFORM, true);

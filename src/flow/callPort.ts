import type { ExecutionKey } from "./store.js";

export interface FlowCallRequest { key: ExecutionKey; groupId: string; purpose: string; prompt: string; responseSchema: Record<string, unknown>; maxOutputTokens: number }
export interface FlowCallPort { request(req: FlowCallRequest): void }
/** What a call request leaves behind (calls.ts, at claim): the driver run that answers it. */
export interface CallRef { runId: string; purpose: string }

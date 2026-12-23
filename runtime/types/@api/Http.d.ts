import type { HttpInfo, HttpRequestInfo } from "@utils/types";

// Cinder only: Discord's own requests to its API. The fields `httpRequest`, `httpResponse`, `httpBlock`
// and `httpUrl` of definePlugin do this for a plugin.

/** route: "METHOD /path" with every id as `:id`. Returns what takes the handler out again. No I/O in a handler: Discord waits. */
export function addHttpInterceptor(kind: "request" | "response", route: string, handler: (body: any, request: HttpInfo) => unknown): () => void;
/** true stops the request. It never completes, so only for ones that nobody waits for. */
export function addHttpInterceptor(kind: "block", route: string, handler: (request: HttpRequestInfo) => unknown): () => void;
/** GET only: return another "/path?query", or nothing. */
export function addHttpInterceptor(kind: "url", route: string, handler: (url: string, request: HttpRequestInfo) => string | null | undefined | void): () => void;

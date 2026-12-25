import type { HttpRequestInfo } from "@utils/types";

/**
 * Changes requests to Discord's API while Discord runs. A plugin that always does it uses `httpRequest`, `httpResponse`,
 * `httpBlock` or `httpUrl` instead, which say what the function gets and gives back.
 * @param route for example "GET /users/:id/profile"
 * @returns a function that ends it
 */
export function addHttpInterceptor(kind: "request" | "response", route: string, change: (body: any, request: HttpRequestInfo) => any): () => void;
export function addHttpInterceptor(kind: "block", route: string, stop: (request: HttpRequestInfo) => boolean | null | undefined | void): () => void;
export function addHttpInterceptor(kind: "url", route: string, change: (url: string, request: HttpRequestInfo) => string | null | undefined | void): () => void;

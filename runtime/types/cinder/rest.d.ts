export interface RestResponse<T = any> {
    ok: boolean;
    status: number;
    /** Parsed from JSON. */
    body: T;
    text: string;
    headers: Record<string, string>;
}
export interface RestRequest {
    /** Under the API's root: "/users/@me". */
    url: string;
    query?: Record<string, any>;
    /** Sent as JSON; a FormData or Blob as a form. */
    body?: any;
    attachments?: { name: string; file: Blob; filename?: string }[];
    fields?: { name: string; value: string }[];
    /** Cinder only: what the user is told when the change isn't made because two accounts are connected (cinder/accounts). */
    refused?: string;
    [option: string]: any;
}
type Send = <T = any>(request: RestRequest | string) => Promise<RestResponse<T>>;
/**
 * Discord's API through Discord's own client, with its session and rate limits: Cinder never sees the
 * token. A failed request rejects with `{ ok: false, status, body }`,
 * and `twoAccounts: true` when Cinder wasn't sure which account a change would be for.
 */
export const RestAPI: { get: Send; post: Send; put: Send; patch: Send; del: Send; delete: Send };

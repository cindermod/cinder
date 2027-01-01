/** What a request can have. */
export interface RestRequest {
    /** The part after Discord's address, for example `"/users/@me"`. */
    url: string;
    /** What goes behind the `?`. */
    query?: Record<string, string | number | boolean | null | undefined>;
    /** Sent as JSON. A `FormData` or a `Blob` is sent as a file. */
    body?: any;
    /** Files; `body` goes with them. Not on phones. */
    attachments?: { name: string; file: Blob; filename?: string; }[];
    fields?: { name: string; value: string; }[];
    /** What Cinder says when it can't tell for which account it would be. */
    refused?: string;
    [option: string]: any;
}
export interface RestResponse {
    ok: true;
    status: number;
    body: any;
    text: string;
    headers: {};
}
/** What a request fails with. `status` is 0 when there was no answer. */
export interface RestError extends Error {
    ok: false;
    status: number;
    body?: any;
    text?: string;
    /** It wasn't sent: two accounts are connected. */
    twoAccounts?: true;
}
type Send = (request: string | RestRequest) => Promise<RestResponse>;
/**
 * Asks Discord's server, through Discord's own app and with its limits. Fails (see `RestError`) when Discord says no.
 * @example
 * const { body } = await RestAPI.get("/users/@me");
 */
export const RestAPI: { get: Send; post: Send; put: Send; patch: Send; del: Send; delete: Send; };

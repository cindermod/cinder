/** What Discord wants as an activity's picture: a link is handed to Discord once, an asset's name becomes its id. */
export function assetResolver(cache: { get(link: string): string | undefined; set(link: string, path: string): void }): {
    resolve(applicationId: string, key: string): Promise<string | null>;
    known(applicationId: string, name: string): string | undefined;
};
export function isLink(key: string): boolean;
/** "Share your detected activities" of the account. Hand its handlers what your plugin gets; add an activity only while allowed(). */
export function activitySharing(changed?: (allowed: boolean) => void): {
    allowed(): boolean;
    ask(): void;
    isKnown(): boolean;
    start(): void;
    stop(): void;
    flux: Record<string, (event: any) => void>;
    httpRequest: Record<string, (body: any, request: any) => any>;
    httpResponse: Record<string, (body: any, request: any) => any>;
    gatewaySend: Record<string, (d: any) => any>;
};
/** @internal */
export function showCurrentGameOf(base64: string): boolean | null | undefined;

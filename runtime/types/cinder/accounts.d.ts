/** Are two accounts connected, or did one just leave? Then Cinder sends nothing that changes something. */
export function twoAccounts(): boolean;
/** Is this account connected? `true` also when Cinder doesn't know. */
export function isConnected(id: string): boolean;
/** Runs `callback` when `twoAccounts()` changes. Gives the function that ends it. */
export function onAccountsChange(callback: () => void): () => void;
/** For answers that must not come from another account: `sent()` in `httpRequest`, `answered()` in `httpResponse`. */
export function requestTracker(): {
    sent(path: string): void;
    /** `false` when the answer may be for another account. */
    answered(path: string): boolean;
};
/** Says once that a plugin couldn't change something because two accounts are connected. */
export function tellRefused(who: string | null, text?: string): void;

// Two accounts connected at once: a change a plugin asks Discord for could happen as the other one, so only GET
// requests go out until Cinder knows which account is shown. Any other rejects with `twoAccounts: true`.

/** Whether changes are refused now. */
export const twoAccounts: () => boolean;
/** Whether this account is connected, as far as Cinder knows (yes when it doesn't know). */
export const isConnected: (userId: string) => boolean;
/** Calls back each time that changes. Returns what removes the listener. */
export function onAccountsChange(listener: () => void): () => void;
/** Tells the user, once per plugin and text, that a change was not made. */
export function tellRefused(plugin: string | null | undefined, text?: string): void;

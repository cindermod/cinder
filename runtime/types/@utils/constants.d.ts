/** Somebody who made a plugin. */
export interface Dev {
    name: string;
    /** Their Discord id, `0n` if Cinder doesn't know it. */
    id: bigint;
}
/** The people who make plugins. Any name works, so a Vencord plugin keeps its authors. For your own use `{ name: "Ada", id: 0n }`. */
export const Devs: { readonly [name: string]: Dev; };
/** The same as `Devs`. */
export const EquicordDevs: typeof Devs;
/** Cinder has no such channel: always `"0"`. */
export const SUPPORT_CHANNEL_ID: string;
export const IS_WINDOWS: boolean;
export const IS_MAC: boolean;
export const IS_LINUX: boolean;
/** Cinder's own: a phone. */
export const IS_MOBILE: boolean;

import type { PluginAuthor } from "./types";

/** Vencord's authors, for its plugins. Any name works; for your own write `{ name, id }` yourself. */
export const Devs: Readonly<Record<string, PluginAuthor>>;
export const EquicordDevs: Readonly<Record<string, PluginAuthor>>;
/** Vencord's own server, where Cinder has nothing: "0", which no server, channel or role has. */
export const SUPPORT_CHANNEL_ID: string;
export const SUPPORT_CATEGORY_ID: string;
export const KNOWN_ISSUES_CHANNEL_ID: string;
export const VENCORD_GUILD_ID: string;
export const VENBOT_USER_ID: string;
export const DONOR_ROLE_ID: string;
export const CONTRIB_ROLE_ID: string;
export const REGULAR_ROLE_ID: string;
/** @deprecated Always empty. */
export const SUPPORT_CHANNEL_IDS: readonly string[];
/** @deprecated Always empty. */
export const DevsById: Readonly<Record<string, PluginAuthor>>;
export const IS_WINDOWS: boolean;
export const IS_MAC: boolean;
export const IS_LINUX: boolean;
/** A phone: the desktop's menus, windows and keys differ there. */
export const IS_MOBILE: boolean;

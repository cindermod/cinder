import type { PluginAuthor } from "./types";

/** Vencord's authors, for its plugins. Any name works; for your own write `{ name, id }` yourself. */
export const Devs: Readonly<Record<string, PluginAuthor>>;
export const EquicordDevs: Readonly<Record<string, PluginAuthor>>;
export const SUPPORT_CHANNEL_ID: string;
export const IS_WINDOWS: boolean;
export const IS_MAC: boolean;
export const IS_LINUX: boolean;
/** A phone: the desktop's menus, windows and keys differ there. */
export const IS_MOBILE: boolean;

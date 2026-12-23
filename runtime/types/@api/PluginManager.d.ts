import type { Plugin } from "@utils/types";

/** The plugins by their names, as definePlugin got them. */
export const plugins: Record<string, Plugin & Record<string, any>>;
export function isPluginEnabled(name: string): boolean;

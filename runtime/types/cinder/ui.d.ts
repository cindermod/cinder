import type { MouseEvent, ReactNode } from "react";

/** A place in Discord's window where a plugin can draw. Which ones there are depends on the system. */
export type SlotName = "accountpanel-above" | "memberlist-above" | "settings-footer" | (string & {});
/** Draws something in that place. Take it away again in `stop()`. */
export function addSlotRenderer(slot: SlotName, render: () => ReactNode): void;
export function removeSlotRenderer(slot: SlotName, render: () => ReactNode): void;
/** The same for places that come and go, for example one at each message: gives a `Map` of place and function. */
export function addSlotProvider(provider: () => Map<string, () => ReactNode>, changes?: (type: string, data: any) => boolean): void;
export function removeSlotProvider(provider: () => Map<string, () => ReactNode>): void;
/** Runs when somebody right-clicks one of Discord's own parts. For now there is one: your name at the bottom left. */
export function addElementContextMenu(name: "account-panel", callback: (event: MouseEvent) => void): void;
export function removeElementContextMenu(name: "account-panel", callback: (event: MouseEvent) => void): void;
/** Use as data-click-revision on a row to ignore late clicks when a different object takes its place. */
export function clickRevision(target: object): number;
/** Draws everything of all plugins again, soon. */
export function schedule(...args: any[]): void;
/** Cinder's own use. */
export function renderAll(onlyDue?: boolean): void;
/** Cinder's own use. */
export function describe(tree: ReactNode, clicks?: number[], prefix?: string): any;
/** Cinder's own use. */
export function owned(tree: ReactNode, owner: string | null): any;

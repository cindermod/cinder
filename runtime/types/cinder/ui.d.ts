// Cinder only: places in Discord where elements can be drawn. The @api modules are made of these.
import type { MouseEvent, ReactNode } from "react";

/** A right-click on one of Phoenix's own elements: "account-panel", your name at the bottom left. */
export function addElementContextMenu(name: "account-panel", handler: (event: MouseEvent) => void): void;
export function removeElementContextMenu(name: "account-panel", handler: (event: MouseEvent) => void): void;
export function addSlotRenderer(slot: string, render: () => ReactNode): void;
export function removeSlotRenderer(slot: string, render: () => ReactNode): void;
/** Slots named while they are drawn, one for each message for example. */
export function addSlotProvider(provider: () => Map<string, () => ReactNode>): void;
export function removeSlotProvider(provider: () => Map<string, () => ReactNode>): void;
/** Draws all slots again now; schedule does it soon, and once for many calls. */
export function renderAll(): void;
export function schedule(soon?: boolean): void;
/** @internal */
export function owned(tree: ReactNode, owner?: string | null): any;
/** @internal */
export function describe(tree: ReactNode, clicks?: number[], prefix?: string): any;

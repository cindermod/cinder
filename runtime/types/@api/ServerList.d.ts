import type { ReactNode } from "react";

export const ServerListRenderPosition: { readonly Above: 0; readonly In: 1 };
export type ServerListRenderPosition = 0 | 1;
/** An element below the Home button. */
export function addServerListElement(position: ServerListRenderPosition, render: () => ReactNode): void;
export function removeServerListElement(position: ServerListRenderPosition, render: () => ReactNode): void;
/** @internal */
export function renderAll(position: ServerListRenderPosition): ReactNode[];

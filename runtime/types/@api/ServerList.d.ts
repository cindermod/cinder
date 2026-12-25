/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { ReactNode } from "react";

/** Where in the list of servers something stands. */
export declare enum ServerListRenderPosition {
    /** Above the servers. */
    Above = 0,
    /** Among them, at the start. */
    In = 1,
}
/** Draws something in the list of servers. Call it in `start`. */
export function addServerListElement(position: ServerListRenderPosition, render: () => ReactNode): void;
/** Ends it. It has to be the same function. */
export function removeServerListElement(position: ServerListRenderPosition, render: () => ReactNode): void;
/** Used by Cinder itself. */
export function renderAll(position: ServerListRenderPosition): ReactNode[];

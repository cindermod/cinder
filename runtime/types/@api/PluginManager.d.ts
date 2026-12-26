/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Plugin } from "@utils/types";

/** All plugins, by their names. `undefined` for a name that no plugin has. */
export const plugins: Record<string, Plugin>;
/**
 * Whether a plugin runs.
 * @example if (isPluginEnabled("FakeNitro")) return;
 */
export function isPluginEnabled(name: string): boolean;

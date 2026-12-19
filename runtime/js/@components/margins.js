/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/margins.ts. The class names are Vencord's; Cinder's element trees read
// them as margins (cinder/ui.js).
const Directions = ["top", "bottom", "left", "right"];
const Sizes = [8, 16, 20];
export const Margins = {};
for (const d of Directions) for (const s of Sizes) Margins[`${d}${s}`] = `vc-margin-${d}-${s}`;
export function generateMarginCss() { return ""; }

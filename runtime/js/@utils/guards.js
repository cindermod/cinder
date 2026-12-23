/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/guards.ts
export const isTruthy = item => Boolean(item);
export const isNonNullish = item => item != null;

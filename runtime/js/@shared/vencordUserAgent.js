/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/shared/vencordUserAgent.ts. Cinder says that it is Cinder.
import { gitHash, version } from "cinder/version";
export { gitHash };
export const gitRemote = "";
export const VENCORD_USER_AGENT = `Cinder/${version}`;

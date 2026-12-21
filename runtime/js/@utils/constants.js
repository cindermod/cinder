/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/constants.ts. Devs.<Name> works for any name, so ported plugins keep their
// author lists; the id is unknown (0n) unless listed here.
const known = {
    Inimi: { name: "Inimi", id: 301062520679170066n },
};
export const Devs = new Proxy(known, {
    get: (t, k) => typeof k !== "string" ? undefined : (t[k] ?? { name: k, id: 0n }),
});
export const EquicordDevs = Devs;
export const SUPPORT_CHANNEL_ID = "0";
// The platform the host says it runs on (__native.hostInfo, js/cinder.js "the host"); Windows on a
// desktop core from before hostInfo. Vencord reads navigator.platform, which Cinder doesn't have.
const platform = globalThis.__cinder?.host?.platform() ?? "windows";
export const IS_WINDOWS = platform === "windows", IS_MAC = platform === "macos", IS_LINUX = platform === "linux";
// Cinder extra: a phone (the iOS and Android hosts).
export const IS_MOBILE = platform === "ios" || platform === "android";

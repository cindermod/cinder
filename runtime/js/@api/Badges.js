/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/api/Badges.ts. Phoenix draws the badges listed in a user's profile response
// (GET /users/:id/profile, `badges: [{ id, description, icon, link }]`) and loads each icon from
// https://cdn.discordapp.com/badge-icons/<icon>.png, so Cinder adds the plugins' badges to that
// response. An icon can be a Discord badge icon hash or any image on cdn.discordapp.com: Cinder
// writes it as a relative path ("../emojis/<id>"), which the URL resolves to that image. Images on
// other hosts (media.discordapp.net included) cannot be shown, nor can `component` badges, and
// `onClick` is not called. Clicking a badge on your own profile opens "Your badges", where Cinder
// lists the badges too (see injectDirectory); on other profiles `link` is passed on, untested.
// Badges show the next time Phoenix fetches the profile.
import { addHttpInterceptor } from "@api/Http";
import { SelectedGuildStore, UserStore } from "@webpack/common";

export const BadgePosition = { START: 0, END: 1 };
export const BadgeRarity = { COMMON: 1, RARE: 2, EPIC: 3, MYTHIC: 5 };

const C = globalThis.__cinder;
const Badges = new Map();   // badge -> { owner for callbacks, source for removal }
let unhooks = null;   // the http interceptors' removers while any badge is added
// The interceptors are this API's, no plugin's (even when the first badge comes from one's start()).
for (const fn of [injectBadges, injectDirectory, stripDirectoryIds]) C.unowned(fn);
const warned = new Set();

export function addProfileBadge(badge) {
    if (!Badges.has(badge)) Badges.set(badge, { owner: C.currentOwner(), source: C.registrationSource() });
    if (!unhooks) {
        unhooks = [
            addHttpInterceptor("response", "GET /users/:id/profile", injectBadges),
            addHttpInterceptor("response", "GET /users/@me/badges", injectDirectory)
        ];
        // The badge editor on your profile ("Customize your badges") lists them too; keep
        // Cinder's ids out of what it saves (display_order, hidden_badges).
        for (const m of ["PATCH", "PUT", "POST"])
            unhooks.push(addHttpInterceptor("request", `${m} /users/@me/badges/settings`, stripDirectoryIds));
    }
}

export function removeProfileBadge(badge) {
    const removed = Badges.delete(badge);
    // The last badge gone: take the interceptors out too, so a plugin that stops leaves none.
    if (!Badges.size && unhooks) {
        for (const unhook of unhooks) unhook();
        unhooks = null;
    }
    return removed;
}

C.removed.add(name => {
    for (const [badge, entry] of Badges) if (C.registeredBy(entry.source, name)) removeProfileBadge(badge);
});

export function _getBadges(args) {
    const badges = [];
    for (const [badge, { owner: o }] of Badges) {
        try {
            if (badge.shouldShow && !C.runAs(o, badge.shouldShow, badge, args)) continue;
            // Children of getBadges go where their parent says (Vencord does the same).
            const b = badge.getBadges
                ? C.runAs(o, badge.getBadges, badge, args).map(x => ({ ...args, ...x, position: badge.position }))
                : [{ ...args, ...badge }];
            if (badge.position === BadgePosition.START) badges.unshift(...b);
            else badges.push(...b);
        } catch (e) {
            console.error("Badges: a badge threw", e);
        }
    }
    return badges;
}

// The `icon` Phoenix gets for an image URL, or null when it cannot show it.
export function badgeIcon(src) {
    if (typeof src !== "string" || !src) return null;
    if (/^[0-9a-f]{32}$/.test(src)) return src;   // a Discord badge icon hash
    // Only cdn.discordapp.com: the relative icon resolves against it, and media.discordapp.net
    // paths (external/, attachments proxied for resizing) do not all exist there.
    const m = /^https?:\/\/cdn\.discordapp\.com\/([^?#]+)(\?[^#]*)?/.exec(src);
    if (!m) {
        if (!warned.has(src)) { warned.add(src); console.warn(`Badges: ${src} is not on Discord's CDN, Phoenix cannot show it`); }
        return null;
    }
    const [, path, query] = m;
    // Phoenix appends ".png": drop ours, or let it land in the query string.
    if (!query && path.endsWith(".png")) return "../" + path.slice(0, -4);
    return "../" + path + (query ? query + "&cinder=" : "?");
}

function injectBadges(body, info) {
    if (!body || typeof body !== "object" || !Badges.size) return;
    const userId = /\/users\/(\d+)\/profile/.exec(info.path)?.[1];
    if (!userId) return;
    // Phoenix fetches profiles without guild_id, so the open server stands in for it.
    const guildId = /[?&]guild_id=(\d+)/.exec(info.path)?.[1] ?? SelectedGuildStore.getGuildId() ?? "";
    const start = [], end = [];
    let n = 0;
    for (const b of _getBadges({ userId, guildId })) {
        const icon = badgeIcon(b.iconSrc ?? b.image);
        if (!icon) continue;
        const entry = { id: b.key ?? b.id ?? `cinder-${n++}`, description: b.description ?? b.name ?? "", icon };
        if (b.link) entry.link = b.link;
        (b.position === BadgePosition.START ? start : end).push(entry);
    }
    if (!start.length && !end.length) return;
    body.badges = [...start, ...(Array.isArray(body.badges) ? body.badges : []), ...end];
    return body;
}

// "Your badges" (clicking a badge on your own profile) lists GET /users/@me/badges:
// { badges: [{ badge_id (a number), name, rarity, simple_icon_url, simple_icon_raster_url,
// is_earnable, owned, hidden }] }. Vencord adds its badges there too (name, rarity, largeIconSrc).
// Their ids are numbers far above Discord's own, stable per badge for the session.
const directoryIds = new Map();
function directoryId(key) {
    if (!directoryIds.has(key)) directoryIds.set(key, 2_000_000_000 + directoryIds.size);
    return directoryIds.get(key);
}

function injectDirectory(body) {
    const userId = UserStore.getCurrentUser()?.id;
    if (!userId || !Array.isArray(body?.badges) || !Badges.size) return;
    const guildId = SelectedGuildStore.getGuildId() ?? "";
    let added = 0;
    for (const b of _getBadges({ userId, guildId })) {
        if (b.directory === false) continue;   // Cinder: shown on profiles only (PlatformIndicators)
        let src = b.largeIconSrc ?? b.iconSrc ?? b.image;
        if (typeof src === "string" && /^[0-9a-f]{32}$/.test(src)) src = `https://cdn.discordapp.com/badge-icons/${src}.png`;
        if (!badgeIcon(src)) continue;
        const name = b.name ?? b.description ?? "";
        body.badges.push({
            badge_id: directoryId(`${b.id ?? ""}|${name}|${src}`),
            name,
            rarity: b.rarity ?? BadgeRarity.COMMON,
            simple_icon_url: src,
            simple_icon_raster_url: src,
            is_earnable: false,
            owned: true,
            hidden: false,
        });
        added++;
    }
    return added ? body : undefined;
}

const isCinderId = id => Number(id) >= 2_000_000_000 && Number(id) < 2_000_000_000 + 1_000_000;
function stripDirectoryIds(body) {
    if (!body || typeof body !== "object") return;
    let changed = false;
    for (const key of ["display_order", "hidden_badges"]) {
        if (!Array.isArray(body[key])) continue;
        const kept = body[key].filter(id => !isCinderId(id));
        if (kept.length !== body[key].length) { body[key] = kept; changed = true; }
    }
    return changed ? body : undefined;
}

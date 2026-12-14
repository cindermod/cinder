// Vencord: src/api/Badges.ts. Phoenix draws the badges listed in a user's profile response
// (GET /users/:id/profile, `badges: [{ id, description, icon, link }]`) and loads each icon from
// https://cdn.discordapp.com/badge-icons/<icon>.png, so Cinder adds the plugins' badges to that
// response. An icon can be a Discord badge icon hash or any image on Discord's CDN: Cinder writes
// it as a relative path ("../emojis/<id>"), which the URL resolves to that image. Images on other
// hosts cannot be shown (Phoenix only loads from the CDN), nor can `component` badges; `onClick`
// is not called (Phoenix opens `link`). Badges show the next time Phoenix fetches the profile.
import { addHttpInterceptor } from "@api/Http";

export const BadgePosition = { START: 0, END: 1 };
export const BadgeRarity = { COMMON: 1, RARE: 2, EPIC: 3, MYTHIC: 5 };

const Badges = new Set();
let installed = false;
const warned = new Set();

export function addProfileBadge(badge) {
    Badges.add(badge);
    if (!installed) {
        installed = true;
        addHttpInterceptor("response", "GET /users/:id/profile", injectBadges);
    }
}

export function removeProfileBadge(badge) {
    return Badges.delete(badge);
}

export function _getBadges(args) {
    const badges = [];
    for (const badge of Badges) {
        try {
            if (badge.shouldShow && !badge.shouldShow(args)) continue;
            const b = badge.getBadges ? badge.getBadges(args).map(x => ({ ...args, ...x })) : [{ ...args, ...badge }];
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
    const m = /^https?:\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net)\/([^?#]+)(\?[^#]*)?/.exec(src);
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
    const guildId = /[?&]guild_id=(\d+)/.exec(info.path)?.[1] ?? "";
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

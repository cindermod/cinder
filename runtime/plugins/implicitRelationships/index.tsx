/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2023 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

// Cinder: Vencord adds an "Implicit" section to the Friends tab: the people Discord's affinities say
// you talk to most (UserAffinitiesStore, GET /users/@me/affinities/v2/users) who are not friends,
// blocked or pending, sorted by that affinity. Phoenix's Friends page is native and takes no new
// section (a local relationship of type 5 shows in no tab, checked live), so here the list is in this
// plugin's settings, with Message (opens or starts the DM, as Discord's button does) and Profile (in
// the browser, as Cinder's openUserProfile). Users Cinder hasn't seen are looked up through
// UserUtils.getUser (REST) for the rows shown, a page of 25 at a time; Vencord asks the gateway
// (op 8), which a plugin can't send on Phoenix.

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { openUserProfile } from "@utils/discord";
import definePlugin, { OptionType } from "@utils/types";
import { Button, ChannelStore, NavigationRouter, RelationshipStore, RestAPI, showToast, Toasts, UserAffinitiesStore, UserStore, UserUtils, useEffect, useRef, useState } from "@webpack/common";

export const PAGE = 25;

// Not a friend, blocked, pending or ignored: no relationship at all (Vencord's test), and not you.
export function implicitAffinities() {
    const me = UserStore.getCurrentUser()?.id;
    return UserAffinitiesStore.getUserAffinities().filter(a => a.otherUserId !== me && !RelationshipStore.getRelationshipType(a.otherUserId));
}

const nameOf = (u: any) => u?.globalName ?? u?.global_name ?? u?.username;
// Closest first (rank 1); without a rank, after everyone with one. Else by name, unknown names last.
export function sortImplicit(list: any[], byAffinity: boolean, users: Map<string, any>) {
    const rank = (a: any) => a.communicationRank ?? Number.MAX_SAFE_INTEGER;
    const name = (a: any) => nameOf(users.get(a.otherUserId) ?? UserStore.getUser(a.otherUserId))?.toLowerCase() ?? "￿";
    return [...list].sort(byAffinity ? (a, b) => rank(a) - rank(b) : (a, b) => name(a).localeCompare(name(b)));
}

const avatarOf = (u: any, id: string) => u?.avatar
    ? `https://cdn.discordapp.com/avatars/${id}/${u.avatar}.png?size=32`
    : `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(id) >> 22n) % 6n)}.png`;

// Discord's Message button: the DM if there is one, else POST /users/@me/channels makes it (no
// message is sent), then it is opened.
export async function openDm(userId: string) {
    let id = ChannelStore.getDMFromUserId?.(userId);
    if (!id) {
        const res = await RestAPI.post({ url: "/users/@me/channels", body: { recipients: [userId] } }).catch(() => null);
        id = res?.body?.id;
    }
    if (!id) return void showToast("Couldn't open a DM with that user", Toasts.Type.FAILURE);
    NavigationRouter.transitionTo(`/channels/@me/${id}`);
}

function ImplicitList() {
    const [state, setState] = useState<"loading" | "failed" | "ready">(UserAffinitiesStore.getState().lastFetched ? "ready" : "loading");
    const [shown, setShown] = useState(PAGE);
    const [, setTick] = useState(0);
    const users = useRef(new Map<string, any>());    // users fetched over REST (null: Discord doesn't know them)
    const asked = useRef(new Set<string>());
    const load = (force = false) => {
        if (force || !UserAffinitiesStore.getState().lastFetched) setState("loading");
        UserAffinitiesStore.fetch(force).then(ok => setState(ok ? "ready" : "failed"), () => setState("failed"));
    };
    useEffect(() => { load(); }, []);
    const list = state === "ready" ? sortImplicit(implicitAffinities(), settings.store.sortByAffinity, users.current) : [];
    const page = list.slice(0, shown);
    // The rows shown whose user Cinder hasn't seen: looked up one after another, once each.
    const missing = page.map(a => a.otherUserId).filter(id => !UserStore.getUser(id) && !asked.current.has(id));
    useEffect(() => {
        if (!missing.length) return;
        for (const id of missing) asked.current.add(id);
        (async () => {
            for (const id of missing) {
                users.current.set(id, await UserUtils.getUser(id).catch(() => null));
                setTick(t => t + 1);
            }
        })();
    }, [missing.join(",")]);

    if (state === "loading") return <span style={{ color: "var(--text-muted)" }}>Loading the people you talk to most...</span>;
    if (state === "failed") return (
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ color: "var(--text-muted)" }}>Couldn't load your affinities from Discord.</span>
            <Button size="small" variant="secondary" onClick={() => load(true)}>Retry</Button>
        </div>
    );
    if (!list.length) return <span style={{ color: "var(--text-muted)" }}>No implicit relationships: everyone Discord counts as close is already a friend, pending, blocked or ignored.</span>;
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <span style={{ fontWeight: 600, fontSize: 14 }}>{`Implicit — ${list.length}`}</span>
            {page.map(a => {
                const id = a.otherUserId;
                const u = UserStore.getUser(id) ?? users.current.get(id);
                const name = nameOf(u) ?? (users.current.has(id) ? "Unknown user" : "Loading...");
                return (
                    <div key={id} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <img src={avatarOf(u, id)} width={24} height={24} style={{ borderRadius: "50%" }} />
                        <span style={{ fontSize: 14, flexGrow: 1 }}>{name}</span>
                        {a.communicationRank != null && <span style={{ fontSize: 12, color: "var(--text-muted)" }}>{`#${a.communicationRank}`}</span>}
                        <Button size="small" variant="secondary" onClick={() => openDm(id)}>Message</Button>
                        <Button size="small" variant="secondary" onClick={() => openUserProfile(id)}>Profile</Button>
                    </div>
                );
            })}
            {list.length > shown && <Button size="small" variant="secondary" onClick={() => setShown(n => n + PAGE)}>{`Show more (${list.length - shown})`}</Button>}
        </div>
    );
}

const settings = definePluginSettings({
    sortByAffinity: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Whether to sort implicit relationships by their affinity to you.",
    },
    list: {
        type: OptionType.COMPONENT,
        description: "",
        component: () => <ImplicitList />,
    },
});

export default definePlugin({
    name: "ImplicitRelationships",
    description: "Shows your implicit relationships in the Friends tab.",
    tags: ["Friends", "Servers"],
    authors: [Devs.Dolfies],
    settings,
});

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Vencord: src/plugins/serverInfo/UserRow.tsx. Discord's UserInfo (avatar, name, account name,
 * activity) is drawn as the avatar, the status dot, the display name and the username; a click opens the
 * profile.
 */

import ErrorBoundary from "@components/ErrorBoundary";
import { openUserProfile } from "@utils/discord";
import { PresenceStore, UserStore, useStatusFillColor } from "@webpack/common";
import { clickRevision } from "cinder/ui";

export const UserRow = ({ id }: { id: string; guildId: string; }) => {
    const user = UserStore.getUser(id);
    const status = PresenceStore.getStatus(id);
    const color = useStatusFillColor(status);

    if (!user) return null;

    const name = user.globalName || user.global_name || user.username || "Unknown user";
    const custom = PresenceStore.getActivities(id).find((a: any) => a.type === 4)?.state;

    return (
        <ErrorBoundary noop>
            <div
                data-click-revision={clickRevision(user)}
                style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: 12, padding: "8px 8px", borderRadius: 8 }}
                hoverBackground="var(--background-modifier-hover, #3f4147)"
                onClick={() => openUserProfile(id)}
            >
                <img src={user.getAvatarURL(void 0, 64)} style={{ width: 32, height: 32, borderRadius: "50%" }} />
                <span style={{ color }}>●</span>
                <div style={{ display: "flex", flexDirection: "column" }}>
                    <div style={{ display: "flex", flexDirection: "row", gap: 6 }}>
                        <span style={{ color: "var(--header-primary, #f2f3f5)", fontWeight: 600 }}>{name}</span>
                        {user.username && user.username !== name && <span style={{ color: "var(--text-muted)" }}>{user.username}</span>}
                    </div>
                    {custom && <span style={{ color: "var(--text-muted)", fontSize: 12 }}>{custom}</span>}
                </div>
            </div>
        </ErrorBoundary>
    );
};

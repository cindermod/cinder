/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Adapted for Cinder on 2026-12-22 from https://github.com/Equicord/Equicord/blob/4e5130f1115b5b33e135661d0795100fb3fe3418/src/equicordplugins/inRole/RoleMembersModal.tsx
// (names instead of mentions, sorted; a click opens the profile, as on a mention).

import { Paragraph } from "@components/Paragraph";
import { openUserProfile } from "@utils/discord";
import { openModal } from "@utils/modal";
import { Modal, UsernameUtils, UserStore } from "@webpack/common";

// More rows than anybody reads make the window slow to draw.
const MAX_ROWS = 200;

export function showInRoleModal(members: any[], role: any, everyone: boolean, stillCurrent: () => boolean, canOpen: (id: string) => boolean, closed: () => void) {
    const collator = new Intl.Collator();
    const people = members
        .map(m => ({ id: m.userId, name: String(m.nick ?? UsernameUtils.getName(UserStore.getUser(m.userId)) ?? m.userId) }))
        .sort((a, b) => collator.compare(a.name, b.name));

    const title = everyone ? `Everyone (${people.length} loaded)` : `Members of role ${role.name} (${people.length})`;
    const subtitle = everyone ? "Only members Discord has loaded are listed." : undefined;
    let open = true;
    const current = () => open && stillCurrent();
    return openModal((props: any) => current() ? (
        <Modal {...props} size="md" title={title} subtitle={subtitle} onClose={() => {
            if (!open) return;
            open = false;
            props.onClose();
        }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {people.slice(0, MAX_ROWS).map(({ id, name }) => (
                    <div key={id} hoverBackground="var(--background-modifier-hover, #3f4147)" style={{ color: "var(--text-link)", padding: "2px 4px", borderRadius: 4 }} onClick={() => { if (current() && canOpen(id)) openUserProfile(id); }}>{`@${name}`}</div>
                ))}
                {people.length > MAX_ROWS && <Paragraph>{`and ${people.length - MAX_ROWS} more`}</Paragraph>}
                {everyone && !people.length && <Paragraph>Scroll through the member list to load members.</Paragraph>}
                {!everyone && !people.length && <Paragraph>Looks like no online cached members with that role were found. Try scrolling down on your member list to cache more users!</Paragraph>}
            </div>
        </Modal>
    ) : null, { onCloseCallback: closed });
}

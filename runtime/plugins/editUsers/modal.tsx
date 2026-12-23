/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord's window, without its tabs: only the name and the pronouns can be changed here.

import { Divider } from "@components/Divider";
import { FormSwitch } from "@components/FormSwitch";
import { Heading } from "@components/Heading";
import { Margins } from "@components/margins";
import { requestRedraw } from "@utils/misc";
import { Modal, openModal, TextInput, useState } from "@webpack/common";

import { emptyOverride, getUserOverride, hasFlag, OverrideFlags, saveUserOverride, UserOverride } from "./data";

function EditModal({ user, modalProps }: { user: any; modalProps: any; }) {
    const [override, setOverride] = useState<UserOverride>(() => ({ ...emptyOverride, ...getUserOverride(user.id) }));

    const setField = <K extends keyof UserOverride,>(key: K, value: UserOverride[K]) =>
        setOverride((override: UserOverride) => ({ ...override, [key]: value }));

    function toggleFlag(flag: OverrideFlags, enabled: boolean) {
        setOverride((override: UserOverride) => ({
            ...override,
            flags: enabled ? override.flags | flag : override.flags & ~flag
        }));
    }

    function save() {
        saveUserOverride(user.id, { ...override, username: override.username.trim(), pronouns: override.pronouns.trim() });
        requestRedraw();
        modalProps.onClose();
    }

    return (
        <Modal
            {...modalProps}
            title={`Edit User ${user.username}`}
            actions={[
                {
                    text: "Reset All",
                    variant: "critical-primary",
                    onClick: () => setOverride({ ...emptyOverride })
                },
                {
                    text: "Save",
                    variant: "primary",
                    onClick: save
                }
            ]}
        >
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                <div style={{ display: "flex", flexDirection: "column" }}>
                    <Heading className={Margins.bottom8}>Display Name</Heading>
                    <TextInput
                        placeholder={user.globalName || user.global_name || user.username}
                        value={override.username}
                        onChange={(value: string) => setField("username", value)}
                    />
                </div>
                <FormSwitch
                    title="Hide server nicknames"
                    value={hasFlag(override.flags, OverrideFlags.DisableNicks)}
                    onChange={(value: boolean) => toggleFlag(OverrideFlags.DisableNicks, value)}
                    hideBorder
                />
                <FormSwitch
                    title="Prefer server nicknames over the override"
                    disabled={hasFlag(override.flags, OverrideFlags.DisableNicks)}
                    value={hasFlag(override.flags, OverrideFlags.PreferServerNicks)}
                    onChange={(value: boolean) => toggleFlag(OverrideFlags.PreferServerNicks, value)}
                    hideBorder
                />
                <Divider />
                <div style={{ display: "flex", flexDirection: "column" }}>
                    <Heading className={Margins.bottom8}>Pronouns</Heading>
                    <TextInput
                        placeholder="Enter pronouns"
                        value={override.pronouns}
                        onChange={(value: string) => setField("pronouns", value)}
                    />
                </div>
            </div>
        </Modal>
    );
}

export const openUserEditModal = (user: any) =>
    openModal((modalProps: any) => <EditModal user={user} modalProps={modalProps} />);

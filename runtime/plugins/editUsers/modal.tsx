/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord's window, without its tabs: only the name, its colour and the pronouns can be changed here. Its colour is typed, as
// Phoenix has no colour picker for plugins.

import { Button } from "@components/Button";
import { Divider } from "@components/Divider";
import { Flex } from "@components/Flex";
import { FormSwitch } from "@components/FormSwitch";
import { Heading } from "@components/Heading";
import { Margins } from "@components/margins";
import { Paragraph } from "@components/Paragraph";
import { hostPlatform, hostWorks } from "cinder/host";
import { requestRedraw } from "@utils/misc";
import { Modal, openModal, TextInput, useState } from "@webpack/common";

import { emptyOverride, getUserOverride, hasFlag, OverrideFlags, parseColor, saveUserOverride, UserOverride } from "./data";

// The places that show another name (not on Linux yet: a name saved there would change nothing).
const namesWork = () => ["text.authorName", "text.replyName", "text.memberRow", "text.dmRow"].some(hostWorks);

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

    const names = namesWork();
    const color = parseColor(override.usernameColor), wrongColor = !!override.usernameColor.trim() && !color;

    function save() {
        if (wrongColor) return;
        saveUserOverride(user.id, { ...override, username: override.username.trim(), usernameColor: color ?? "", pronouns: override.pronouns.trim() });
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
                {names && (
                    <div style={{ display: "flex", flexDirection: "column" }}>
                        <Heading className={Margins.bottom8}>Display Name</Heading>
                        <TextInput
                            placeholder={user.globalName || user.global_name || user.username}
                            value={override.username}
                            onChange={(value: string) => setField("username", value)}
                        />
                    </div>
                )}
                {hostPlatform() === "windows" && <>
                    <div style={{ display: "flex", flexDirection: "column" }}>
                        <Heading className={Margins.bottom8}>Username Color</Heading>
                        <Flex gap="8px" alignItems="center">
                            {color && <div style={{ width: 32, height: 32, flexShrink: 0, borderRadius: 4, background: `#${color}` }} />}
                            <TextInput
                                placeholder="Default, or a color like #FF8800"
                                value={override.usernameColor}
                                onChange={(value: string) => setField("usernameColor", value)}
                            />
                            <Button variant="secondary" disabled={!override.usernameColor} onClick={() => setField("usernameColor", "")}>Reset Color</Button>
                        </Flex>
                        {wrongColor && <Paragraph style={{ color: "var(--text-feedback-critical, #f23f43)" }}>This isn't a color. Write it like #FF8800.</Paragraph>}
                    </div>
                    <FormSwitch
                        title="Override server role colors"
                        description="Use the custom username color even when the user has a colored role."
                        disabled={!color}
                        value={hasFlag(override.flags, OverrideFlags.OverrideRoleColor)}
                        onChange={(value: boolean) => toggleFlag(OverrideFlags.OverrideRoleColor, value)}
                        hideBorder
                    />
                </>}
                {names ? <>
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
                </> : <Paragraph>Cinder can't change names on this system yet.</Paragraph>}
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

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and Megumin
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's Settings plugin (src/plugins/_core/settings.tsx, Devs.Ven,
 * Devs.Megu): its info rows. Vencord adds "Vencord <hash>" (and the Electron and Chromium
 * versions) under Discord's build info at the bottom of the User Settings sidebar; Cinder adds
 * "Cinder <hash>" there, through the "settings-footer" slot that ui/ui_inject.cpp
 * draws under Phoenix's footer (nav/settings/user/footer.rs). The settings pages themselves are
 * Cinder's native ones (ui/native_page.cpp).
 */

import { definePluginSettings } from "@api/Settings";
import { Paragraph } from "@components/Paragraph";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { addSlotRenderer, removeSlotRenderer } from "cinder/ui";
import { gitHash, version } from "cinder/version";

// Vencord's row is "Vencord <hash>", in the same style as Discord's build line just above it.
// Cinder's is "Cinder <major.minor.patch> (<commit>)", the same text as in the installers.
function InfoRows() {
    return (
        <div>
            <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                {`Cinder ${version}${gitHash ? ` (${gitHash})` : ""}`}
            </span>
        </div>
    );
}

// Cinder: which plugins read what is in messages. Each says so in its own file (readsMessages).
function Readers() {
    const all = (globalThis as any).__cinder.readers() as { name: string, on: boolean; }[];
    const names = (on: boolean) => all.filter(p => p.on === on).map(p => p.name).sort().join(", ") || "none";
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <Paragraph>{`Plugins that are on and read what is in your messages: ${names(true)}`}</Paragraph>
            <Paragraph>{`Plugins that would, if you turn them on: ${names(false)}`}</Paragraph>
        </div>
    );
}

const settings = definePluginSettings({
    readers: { type: OptionType.COMPONENT, description: "", component: Readers },
});

export default definePlugin({
    name: "Settings",
    description: "Adds Settings UI and debug info",
    authors: [Devs.Ven, Devs.Megu],
    requires: ["slot.settingsFooter"],
    required: true,
    settings,

    start() {
        addSlotRenderer("settings-footer", InfoRows);
    },
    stop() {
        removeSlotRenderer("settings-footer", InfoRows);
    },
});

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

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { addSlotRenderer, removeSlotRenderer } from "cinder/ui";
import { hostInfo } from "cinder/host";
import { gitHash, version } from "cinder/version";

// Vencord's row is "Vencord <hash>", in the same style as Discord's build line just above it.
// Cinder's is "Cinder <major.minor.patch> (<commit>)", the same text as in the installers. While a patch
// map from a file is in use (the installer's "Advanced"), it says so, with the start of its SHA-256.
function InfoRows() {
    const ownMap = hostInfo()?.ownMap;
    return (
        <div>
            <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                {`Cinder ${version}${gitHash ? ` (${gitHash})` : ""}${ownMap ? `, own patch map ${ownMap.slice(0, 8)}` : ""}`}
            </span>
        </div>
    );
}

export default definePlugin({
    name: "Settings",
    description: "Adds Settings UI and debug info",
    authors: [Devs.Ven, Devs.Megu],
    requires: ["slot.settingsFooter"],
    required: true,

    start() {
        addSlotRenderer("settings-footer", InfoRows);
    },
    stop() {
        removeSlotRenderer("settings-footer", InfoRows);
    },
});

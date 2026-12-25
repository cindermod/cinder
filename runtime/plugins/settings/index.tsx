/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and Megumin
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's Settings plugin (src/plugins/_core/settings.tsx, Devs.Ven,
 * Devs.Megu): its info rows. Vencord adds "Vencord <hash>" (and the Electron and Chromium
 * versions) under Discord's build info at the bottom of the User Settings sidebar; Cinder adds
 * "Cinder <version> (<hash>)" and "Phoenix <version>" there, through the "settings-footer" slot that ui/ui_inject.cpp
 * draws under Phoenix's footer (nav/settings/user/footer.rs). The settings pages themselves are
 * Cinder's native ones (ui/native_page.cpp).
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { hostInfo } from "cinder/host";
import { addSlotRenderer, removeSlotRenderer } from "cinder/ui";
import { gitHash, version } from "cinder/version";

// Vencord's rows are "Vencord <hash>" and the versions of what it runs in, in the same style as Discord's build line just
// above them. Cinder's are "Cinder <major.minor.patch> (<commit>)", the same text as in the installers, and the version of
// Phoenix: Discord's line has another number. A host that doesn't know its version has no second row.
const style = { fontSize: "12px", color: "var(--text-muted)" };

function InfoRows() {
    const phoenix = hostInfo()?.clientVersion;
    return (
        <div>
            <div><span style={style}>{`Cinder ${version}${gitHash ? ` (${gitHash})` : ""}`}</span></div>
            {phoenix && <div><span style={style}>{`Phoenix ${phoenix}`}</span></div>}
        </div>
    );
}

export default definePlugin({
    name: "Settings",
    description: "Adds Settings UI and debug info",
    authors: [Devs.Ven, Devs.Megu],
    privacy: [],
    security: [],
    requires: ["slot.settingsFooter"],
    required: true,

    start() {
        addSlotRenderer("settings-footer", InfoRows);
    },
    stop() {
        removeSlotRenderer("settings-footer", InfoRows);
    },
});

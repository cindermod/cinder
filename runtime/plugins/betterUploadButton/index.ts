/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's BetterUploadButton (Devs.fawn, Devs.Ven).
 *
 * What it does on Phoenix: a click on the composer's "+" opens the file picker, a right click
 * opens the menu it normally opens. Phoenix's button is native, so the work is in native.cpp.
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

export default definePlugin({
    name: "BetterUploadButton",
    authors: [Devs.fawn, Devs.Ven],
    requires: ["hook.BetterUploadButton"],   // its native.cpp does the work
    privacy: [],
    security: [],
    tags: ["Utility", "Shortcuts"],
    description: "Upload with a single click, open menu with right click",
});

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's NoMaskedUrlPaste (Devs.CatNoir).
 *
 * What it does on Phoenix: pasting a link while text is selected replaces the selection with the
 * link, instead of making the masked link `[selection](link)` (Vencord skips Discord's
 * selection-is-expanded branch of its paste handler; on Phoenix the rich text editor's
 * paste-a-link hook is told the pasted text is not a link, so the paste goes in as it is).
 * The editor is Phoenix's native UI, so the work is in this plugin's native.cpp (Cinder's
 * counterpart of a Vencord plugin's patches); it runs while the plugin is enabled. Windows and Linux
 * for now.
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

export default definePlugin({
    name: "NoMaskedUrlPaste",
    authors: [Devs.CatNoir],
    privacy: [],
    security: [],
    description: "Pasting a link while having text selected will not paste as masked URL",
    tags: ["Chat", "Utility"],
});

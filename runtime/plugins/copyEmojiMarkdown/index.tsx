/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's CopyEmojiMarkdown (Devs.HappyEnderman, Devs.Vishnya).
 * The item goes in Phoenix's emoji picker menu ("expression-picker"). There is no DOM target, so
 * Cinder passes the emoji as target.dataset and an <img>-like firstChild whose src says whether the
 * emoji is animated, as Vencord reads them.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { copyWithToast } from "@utils/discord";
import definePlugin, { OptionType } from "@utils/types";
import { Menu } from "@webpack/common";

interface Emoji {
    type: string;
    id: string;
    name: string;
}

interface Target {
    dataset: Emoji;
    firstChild: { src: string; };
}

function getEmojiMarkdown(target: Target): string {
    const { id: emojiId, name: emojiName } = target.dataset;

    const url = new URL(target.firstChild.src);
    const hasParam = url.searchParams.get("animated") === "true";
    const isGif = url.pathname.endsWith(".gif");

    return `<${(hasParam || isGif) ? "a" : ""}:${emojiName.replace(/~\d+$/, "")}:${emojiId}>`;
}

const settings = definePluginSettings({
    copyUnicode: {
        type: OptionType.BOOLEAN,
        description: "Copy standard emoji as Unicode instead of a shortcode.",
        unavailable: "Not on Cinder yet. Discord's picker only identifies custom emoji.",
        default: true,
    },
});

export default definePlugin({
    name: "CopyEmojiMarkdown",
    description: "Copy a custom emoji as Discord markdown from the emoji picker menu.",
    tags: ["Emotes", "Utility"],
    authors: [Devs.HappyEnderman, Devs.Vishnya],
    privacy: [],
    security: [],
    settings,

    contextMenus: {
        "expression-picker"(children, { target }: { target: Target; }) {
            if (target.dataset.type !== "emoji" || !target.dataset.id) return;

            children.push(
                <Menu.MenuItem
                    id="vc-copy-emoji-markdown"
                    label="Copy Emoji Markdown"
                    freshNavAction action={() => {
                        copyWithToast(
                            getEmojiMarkdown(target),
                            "Success! Copied emoji markdown."
                        );
                    }}
                    icon="Copy"
                />
            );
        },
    },
});

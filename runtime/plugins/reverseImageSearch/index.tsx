/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's ReverseImageSearch (Devs.Ven, Devs.Nuckyz).
 * Phoenix's message menu does not say which image was right-clicked, so the items search the
 * message's first image (attachment or embed).
 */

import { findGroupChildrenByChildId } from "@api/ContextMenu";
import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { Menu } from "@webpack/common";

const Engines = {
    Google: "https://lens.google.com/uploadbyurl?url=",
    Yandex: "https://yandex.com/images/search?rpt=imageview&url=",
    SauceNAO: "https://saucenao.com/search.php?url=",
    IQDB: "https://iqdb.org/?url=",
    Bing: "https://www.bing.com/images/search?view=detailv2&iss=sbi&q=imgurl:",
    TinEye: "https://www.tineye.com/search?url=",
    ImgOps: "https://imgops.com/start?url="
} as const;

function search(src: string, engine: string) {
    open(engine + encodeURIComponent(src), "_blank");
}

function firstImage(message: any): string | undefined {
    for (const a of message?.attachments ?? [])
        if (a.content_type?.startsWith("image/") || /\.(png|jpe?g|gif|webp|avif)(\?|$)/i.test(a.url ?? "")) return a.url;
    for (const e of message?.embeds ?? []) {
        const url = e.image?.url ?? e.thumbnail?.url;
        if (url) return url;
    }
    return undefined;
}

function makeSearchItem(src: string) {
    return (
        <Menu.MenuItem label="Search Image" key="search-image" id="search-image">
            {Object.keys(Engines).map(engine => (
                <Menu.MenuItem key={"search-image-" + engine} id={"search-image-" + engine} label={engine} icon="MagnifyingGlass"
                    freshMessageAction
                    action={() => search(src, Engines[engine])} />
            ))}
            <Menu.MenuItem key="search-image-all" id="search-image-all" label="All"
                freshMessageAction
                action={() => Object.values(Engines).forEach(e => search(src, e))} />
        </Menu.MenuItem>
    );
}

export default definePlugin({
    name: "ReverseImageSearch",
    description: "Adds ImageSearch to image context menus",
    authors: [Devs.Ven, Devs.Nuckyz],
    privacy: [
        { text: "Sends the address of the image you search for to the search engine you pick.",
          contacts: ["lens.google.com", "yandex.com", "saucenao.com", "iqdb.org", "www.bing.com", "www.tineye.com", "imgops.com"] },
    ],
    security: [],
    tags: ["Media", "Utility"],

    contextMenus: {
        message(children, { message }) {
            const src = firstImage(message);
            if (!src) return;
            const group = findGroupChildrenByChildId("copy-link", children) ?? children;
            group.push(makeSearchItem(src));
        },
    },
});

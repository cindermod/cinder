/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's ReplaceGoogleSearch (Devs.Moxxie, Devs.Ethan).
 * Phoenix gives plugins no text selection, so the items search the whole message text.
 */

import { findGroupChildrenByChildId } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { Menu } from "@webpack/common";

const DefaultEngines = {
    Google: "https://www.google.com/search?q=",
    DuckDuckGo: "https://duckduckgo.com/?q=",
    Brave: "https://search.brave.com/search?q=",
    Bing: "https://www.bing.com/search?q=",
    Yahoo: "https://search.yahoo.com/search?p=",
    Yandex: "https://yandex.com/search/?text=",
    GitHub: "https://github.com/search?q=",
    Reddit: "https://www.reddit.com/search?q=",
    Wikipedia: "https://wikipedia.org/w/index.php?search=",
    Startpage: "https://www.startpage.com/sp/search?query=",
    Kagi: "https://kagi.com/search?q="
} as const;

const settings = definePluginSettings({
    customEngineName: {
        description: "Name of the custom search engine",
        type: OptionType.STRING,
        placeholder: "Google"
    },
    customEngineURL: {
        description: "The URL of your Engine",
        type: OptionType.STRING,
        placeholder: "https://google.com/search?q="
    },
    replacementEngine: {
        description: "Replace with a specific search engine instead of adding a menu",
        type: OptionType.SELECT,
        options: [
            { label: "Off", value: "off", default: true },
            { label: "Custom Engine", value: "custom" },
            ...Object.keys(DefaultEngines).map(engine => ({ label: engine, value: engine }))
        ]
    }
});

function search(src: string, engine: string) {
    open(engine + encodeURIComponent(src.trim()), "_blank");
}

function makeSearchItem(src: string) {
    const { customEngineName, customEngineURL, replacementEngine } = settings.store;
    const engines = new Map<string, string>(Object.entries(DefaultEngines));
    const custom = customEngineName?.trim();
    const url = customEngineURL?.trim();
    // A custom label can match a built-in. Keep the two choices distinct.
    const duplicate = custom && Object.keys(DefaultEngines).some(name => name.toLowerCase() === custom.toLowerCase());
    const label = duplicate ? custom + " (custom)" : custom;
    if (label && url) engines.set(label, url);

    const name = replacementEngine === "custom" ? (url && label) : replacementEngine;
    const target = name && replacementEngine !== "off" ? engines.get(name) : undefined;
    if (target) {
        return <Menu.MenuItem label={`Search Full Message with ${name}`} id="vc-search-custom-engine" icon="MagnifyingGlass" freshMessageAction action={() => search(src, target)} />;
    }
    return (
        <Menu.MenuItem label="Search Full Message" id="vc-search-text">
            {Array.from(engines, ([engine, destination]) => (
                <Menu.MenuItem key={engine} id={"vc-search-" + engine} label={engine} icon="MagnifyingGlass" freshMessageAction action={() => search(src, destination)} />
            ))}
        </Menu.MenuItem>
    );
}

export default definePlugin({
    name: "ReplaceGoogleSearch",
    description: "Search the full text of a message with an engine you choose.",
    authors: [Devs.Moxxie, Devs.Ethan],
    privacy: [
        { text: "Sends the full message text to the search engine you choose, even if you selected only a few words.",
          contacts: ["www.google.com", "duckduckgo.com", "search.brave.com", "www.bing.com", "search.yahoo.com", "yandex.com", "github.com", "www.reddit.com", "wikipedia.org", "www.startpage.com", "kagi.com"] },
    ],
    security: [],
    settings,

    contextMenus: {
        message(children, { message }) {
            const text = message?.content?.trim();
            if (!text) return;
            const group = findGroupChildrenByChildId("copy-text", children) ?? children;
            group.push(makeSearchItem(text));
        },
    },
});

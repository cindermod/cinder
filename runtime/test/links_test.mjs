// Node test: links (js/cinder.js openUrl, for window.open, @utils/misc, Link, Button and
// @utils/discord). A link to Discord itself opens in the client where the host can (navigate with
// inClient), everything else in the browser (openUrl).
// Run: node runtime/test/links_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const base = { now: () => 1000 };
const info = (o) => () => JSON.stringify({ contract: 1, client: "react-native", arch: "arm64", ...o });

async function links(impl, opts, hostInfo) {
    const navigated = [], opened = [];
    const L = bootCinder({ ...base, ...(hostInfo ? { hostInfo } : {}),
        navigate: (p, inClient) => { navigated.push([p, inClient]); return impl(p); },
        openUrl: u => { opened.push(u); return true; } }, opts);
    const [misc, discord] = await bundle(["@utils/misc", "@utils/discord"]);
    return { L, misc, discord, navigated, opened };
}
{
    // The desktop core where it opens profiles too (Linux): core/navigate_path.h's paths in the client,
    // the rest in the browser.
    const desktopNavigate = p => /^\/(channels\/(@me|\d+)(\/\d+){0,2}|users\/\d+)$/.test(p);
    const { L, misc, discord, navigated, opened } = await links(desktopNavigate);
    misc.openUrl("https://discord.com/channels/1/2/3");
    globalThis.open("https://canary.discord.com/channels/@me/5/");
    await discord.openUserProfile("6");
    misc.openUrl("https://example.com/a?b=1");
    L.openUrl("https://discord.com/channels/1/2?x=y#z");
    L.openUrl("https://discord.gg/abc");
    check("desktop: a channel, a message and a profile open in the client (and never through the OS)", navigated,
        [["/channels/1/2/3", true], ["/channels/@me/5", true], ["/users/6", true], ["/channels/1/2", true]]);
    check("desktop: a web link and an invite open in the browser", opened, ["https://example.com/a?b=1", "https://discord.gg/abc"]);
}
{
    // A desktop core that opens channels only (Windows): it says so, and the profile opens in the browser.
    const { discord, L, navigated, opened } = await links(p => p.startsWith("/channels/"));
    await discord.openUserProfile("6");
    L.openUrl("https://discord.com/channels/1/2");
    check("desktop without profiles: asked, then the browser", [navigated, opened],
        [[["/users/6", true], ["/channels/1/2", true]], ["https://discord.com/users/6"]]);
}
{
    // Where the client can't open it (macOS: no in-client navigation yet): the web link, as before.
    const { L, navigated, opened } = await links(() => false);
    check("no in-client navigation: the web link", [L.openUrl("https://discord.com/channels/1/2"), navigated.length, opened], [true, 1, ["https://discord.com/channels/1/2"]]);
}
{
    // A phone: a profile too stays in the client.
    const { discord, navigated, opened } = await links(() => true, {},
        info({ platform: "android", features: { navigate: "yes", links: "yes" } }));
    await discord.openUserProfile("6");
    check("phone: a profile opens in the client", [navigated, opened], [[["/users/6", true]], []]);
}
{
    // A phone without navigate: the web link.
    const { L, navigated, opened } = await links(() => true, {}, info({ platform: "ios", features: { links: "yes" } }));
    L.openUrl("https://discord.com/users/6");
    check("phone without navigate: the web link, navigate not asked", [navigated, opened], [[], ["https://discord.com/users/6"]]);
}

done();

// Node test: ImageFilename. The lines under a message are the titles Vencord gives its images.
// Run: node runtime/test/imagefilename_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map();
bootCinder({
    now: () => 1000, pluginEnabled: () => true,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
});
const { default: Plugin } = await bundle("plugins/imageFilename/index.tsx");

const lines = message => {
    const out = [], walk = n => {
        if (Array.isArray(n)) n.forEach(walk);
        else if (typeof n === "string") out.push(n);
        else if (n) walk(n.children ?? n.props?.children);
    };
    walk(Plugin.renderMessageAccessory({ message }));
    return out;
};
const cdn = name => `https://cdn.discordapp.com/attachments/1/2/${name}`;
const file = name => ({ url: cdn(name) + "?ex=1&is=2&hm=3" });

check("text only: nothing under it", Plugin.renderMessageAccessory({ message: { id: "1", content: "hi", attachments: [], embeds: [] } }), null);
check("a message Cinder only knows the id of", Plugin.renderMessageAccessory({ message: { id: "1" } }), null);
check("its images, not its other files", lines({ attachments: [file("cat.png"), file("notes.txt"), file("Dog.JPEG")] }), ["cat.png", "Dog.JPEG"]);
check("spaces and letters of a link are readable", lines({ attachments: [file("my%20cat.webp"), file("100%.png")] }), ["my cat.webp", "100%.png"]);
check("linked images and the image of an embed", lines({ embeds: [{ type: "image", url: "https://example.com/a/b.gif?x=1" }, { type: "rich", url: "https://example.com/page", image: { url: "https://example.com/c.avif" } }, { type: "article", url: "https://example.com/d.png" }] }), ["b.gif", "c.avif"]);
check("a GIF: its link", lines({ embeds: [{ type: "gifv", url: "https://tenor.com/view/cat-1" }] }), ["https://tenor.com/view/cat-1"]);
check("a host that only looks like one", lines({ embeds: [{ type: "gifv", url: "https://nottenor.com/view/cat-1" }] }), []);
check("a forwarded message's images", lines({ message_snapshots: [{ message: { attachments: [file("cat.png")] } }] }), ["cat.png"]);
const cat = { type: "image", url: "https://example.com/cat.png" };
const gif = { type: "gifv", url: "https://tenor.com/view/cat-1" };
const rich = { type: "rich", url: "https://example.com/page", image: { url: "https://example.com/dog.gif" } };
const marked = { attachments: [
    { ...file("cat.png"), flags: 8 }, { ...file("dog.png"), filename: "SPOILER_dog.png" },
    file("SPOILER_other.png"), { ...file("visible.webp"), flags: 4 },
] };
check("no automatic title for marked files", lines(marked), ["visible.webp"]);
check("hide the image and the GIF but keep visible links", lines({
    content: "||" + cat.url + " `||` \n " + gif.url + "|| " + rich.url, embeds: [cat, gif, rich],
}), ["dog.gif"]);
check("hide the picture on a hidden page", lines({ content: "||" + rich.url + "||", embeds: [rich] }), []);
check("hide a link to the picture itself", lines({ content: "||" + rich.image.url + "||", embeds: [rich] }), []);
check("an escaped bar stays literal", lines({ content: "\\||" + cat.url + "||", embeds: [cat] }), ["cat.png"]);
check("also linked outside", lines({ content: "||" + cat.url + "|| " + cat.url, embeds: [cat] }), ["cat.png"]);
check("Discord normalized the address", lines({ content: "||https://EXAMPLE.com/cat.png||", embeds: [cat] }), []);
check("Discord encoded the link", lines({ content: "||https://example.com/été.png||",
    embeds: [{ type: "image", url: "https://example.com/%C3%A9t%C3%A9.png" }] }), []);
check("a forwarded spoiler", lines({ message_snapshots: [{ message: { content: "||" + cat.url + "||", embeds: [cat] } }] }), []);
Plugin.settings.store.showFullUrl = true;
check("full URL keeps the same protection", lines({ ...marked, content: "||" + gif.url + "||", embeds: [gif] }), [cdn("visible.webp")]);
check("full URL: without Discord's signature, others as they are", lines({ attachments: [file("cat.png")], embeds: [{ type: "image", url: "https://example.com/b.gif?x=1" }] }), [cdn("cat.png"), "https://example.com/b.gif?x=1"]);

done();

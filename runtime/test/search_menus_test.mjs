// Exercise the actual menu rows and callbacks. The browser only records the
// destination, so no search or image address leaves this test.
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

const opened = [], values = new Map();
let held = false;
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true,
    changesHeld: () => held,
    settingGet: (plugin, key) => values.get(plugin + "." + key),
    settingSet: (plugin, key, value) => { values.set(plugin + "." + key, value); return true; },
    openUrl: url => { opened.push(url); return true; },
    toast: () => true,
});
const [{ default: textSearch }] = await bundle(["plugins/replaceGoogleSearch/index.tsx", "plugins/reverseImageSearch/index.tsx"], { imports: ["cinder/stores"] });
C.sync();
const login = id => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id }, guilds: [] } }));
login("100");

const text = "ReplaceGoogleSearch", image = "ReverseImageSearch";
const message = { id: "1", content: "  the whole message & more + café  " };
const query = encodeURIComponent(message.content.trim());
const menu = (plugin, m) => JSON.parse(C.messageMenu(plugin, JSON.stringify({ channel_id: "9", author: { id: "8" }, ...m })) || "null")?.add ?? [];
const click = (plugin, row) => {
    C.menuAction(plugin, row.id);
    return opened.splice(0);
};
const find = (rows, label) => rows.find(row => row.label === label);
const google = "https://www.google.com/search?q=", custom = "https://example.test/search?q=";
const settings = textSearch.settings.store;

check("empty messages cannot be searched", menu(text, { ...message, content: "    " }), []);
const byEngine = (rows, engine) => rows.find(row => row.label.endsWith(": " + engine));
const previous = byEngine(menu(text, { ...message, id: "2", content: "previous" }), "Google");
const rows = menu(text, message);
ok("every provider says it searches the full message", rows.length > 1 && rows.every(row => row.label.startsWith("Search Full Message: ")));
check("opening the menu sends no text", opened, []);
check("a delayed click cannot search a different message", click(text, previous), []);
check("searches the trimmed message once", click(text, byEngine(rows, "Google")), [google + query]);

settings.customEngineName = "Google";
settings.customEngineURL = custom;
settings.replacementEngine = "Google";
const builtIn = menu(text, message);
check("only the chosen built-in appears", builtIn.map(row => row.label), ["Search Full Message with Google"]);
check("a custom name cannot change the built-in address", click(text, builtIn[0]), [google + query]);
settings.replacementEngine = "custom";
const own = menu(text, message);
check("shows which Google was chosen", own.map(row => row.label), ["Search Full Message with Google (custom)"]);
check("custom selection keeps the configured address", click(text, own[0]), [custom + query]);
settings.replacementEngine = "off";
const both = menu(text, message);
check("built-in in the full menu", click(text, byEngine(both, "Google")), [google + query]);
check("custom in the full menu", click(text, byEngine(both, "Google (custom)")), [custom + query]);
settings.replacementEngine = "custom";
settings.customEngineURL = "  ";
check("incomplete custom settings keep the menu", menu(text, message).map(row => row.label), rows.map(row => row.label));
settings.customEngineName = "Example";
settings.customEngineURL = custom;
check("distinct custom name", menu(text, message).map(row => row.label), ["Search Full Message with Example"]);
const parts = { ...message, content: "Alpha • Beta • Gamma" };
const full = menu(text, parts);
check("the label shows only the scope and engine", full.map(row => row.label), ["Search Full Message with Example"]);
check("the local stand-in receives the exact advertised scope", click(text, full[0]), [custom + encodeURIComponent(parts.content)]);

const first = "https://example.test/picture.png?x=1&y=2", second = "https://example.test/other.webp";
const pictures = { ...message, attachments: [{ content_type: "image/png" }, { url: first }, { url: second }] };
const lens = "https://lens.google.com/uploadbyurl?url=";
const lensItem = m => find(menu(image, m), "Search Image: Google");
check("no image in the message", menu(image, message), []);
const heldPicture = lensItem(pictures);
const replaced = lensItem({ ...pictures, attachments: [{ url: second }] });
check("an edited attachment retires the old click", click(image, heldPicture), []);
check("the updated attachment", click(image, replaced), [lens + encodeURIComponent(second)]);
check("first available link, including the query", click(image, lensItem(pictures)), [lens + encodeURIComponent(first)]);
const received = (url, content_type) => click(image, lensItem({ ...message, attachments: [{ url, content_type }, { url: second }] }));
const signed = "https://example.test/one.JFIF?name=test.png&signature=%2Fa%3D#view";
check("query names cannot turn a document into a picture", received("https://example.test/document.pdf?thumb=a.png"), [lens + encodeURIComponent(second)]);
check("ignore a picture suffix in a fragment", received("https://example.test/clip.mp4#frame.jpg"), [lens + encodeURIComponent(second)]);
check("video type overrides an image extension", received(first, "video/mp4"), [lens + encodeURIComponent(second)]);
check("vector media is skipped", received(first, "Image/SVG+XML; charset=utf-8"), [lens + encodeURIComponent(second)]);
check("an explicit non-image type wins", received(first, "application/octet-stream"), [lens + encodeURIComponent(second)]);
check("keep the entire image address exactly once", received(signed), [lens + encodeURIComponent(signed)]);
const opaque = "https://example.test/download?item=2";
check("image type without an extension", received(opaque, "IMAGE/PNG; charset=binary"), [lens + encodeURIComponent(opaque)]);
for (const ext of ["BMP", "apng"]) {
    const url = "https://example.test/photo." + ext;
    check("also available by extension: " + ext, received(url), [lens + encodeURIComponent(url)]);
}
check("no image action for a document alone", menu(image, { ...message, attachments: [{ url: "https://example.test/file.pdf?cover=a.png" }] }), []);
const thumb = { ...message, embeds: [{ image: { url: "" }, thumbnail: { url: second } }] };
check("thumbnail when the large image has no URL", click(image, lensItem(thumb)), [lens + encodeURIComponent(second)]);
const all = menu(image, pictures);
const destinations = click(image, find(all, "Search Image: All"));
check("All sends one address to each listed provider", destinations.length, all.length - 1);
ok("the same source for every provider", destinations.length > 1 && new Set(destinations).size === destinations.length && destinations.every(url => url.endsWith(encodeURIComponent(first))));

const previousText = menu(text, message)[0], previousImage = lensItem(pictures);
login("200");
check("a different account cannot run either search", [click(text, previousText), click(image, previousImage)], [[], []]);
held = true;
const disabledText = menu(text, message)[0], disabledImage = lensItem(pictures);
check("both actions unavailable during a login change", [disabledText.disabled, disabledImage.disabled], [true, true]);
held = false;
check("disabled actions stay inactive", [click(text, disabledText), click(image, disabledImage)], [[], []]);
done();

// Node test: openImageModal shows a picture in Cinder's viewer, and where Cinder can't draw pictures
// (Linux) opens it in the browser at once, instead of a viewer with nothing in it.
// Run: node runtime/test/imagemodal_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const opened = [], slots = new Map();
let pictures = "yes";
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true, settingGet: () => undefined, settingSet: () => {},
    hostInfo: () => JSON.stringify({ contract: 1, platform: "linux", client: "phoenix", arch: "x64", states: { "image.paint": pictures } }),
    uiSet: (slot, json) => slots.set(slot, json), modalOpen: () => true, modalClose() {},
    imageMarker: (src, w, h) => `[${src} ${w}x${h}]`,
    openUrl: url => { opened.push(url); return true; },
});
const { openImageModal } = await bundle("@utils/discord");
const item = { url: "https://example.com/a.png?size=512", original: "https://example.com/a.png?size=4096", width: 512, height: 512 };
const viewer = () => JSON.stringify([...slots.values()]).includes("example.com/a.png");

openImageModal(item);
check("with pictures: the viewer, and no browser", [viewer(), opened.length], [true, 0]);

slots.clear();
pictures = "no";
C.hostChanged();
openImageModal(item);
check("without: the browser with the large picture, and no empty viewer", [viewer(), opened.splice(0)], [false, [item.original]]);
openImageModal("https://example.com/a.png");
check("... an address alone as well", opened.splice(0), ["https://example.com/a.png"]);
openImageModal(undefined);
check("nothing to show, nothing opened", opened, []);
done();

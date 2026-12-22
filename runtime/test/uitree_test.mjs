// The element trees of js/cinder/ui.js: what only a phone host gets, and that desktop gets nothing new.
import { bootCinder, bundle, check, done } from "./harness.mjs";

const trees = async info => {
    const C = bootCinder({ now: () => 1000, ...(info ? { hostInfo: () => JSON.stringify(info) } : {}) });
    const { describe } = await bundle("cinder/ui", { imports: [] });
    const nodes = node => [node, ...(node.c ?? []).flatMap(nodes)];
    const tree = describe([C.h("button", { "aria-label": "Close", onClick() { } }, "x"), C.h("div", { "aria-label": "not a button" }, "y"), C.h("img", { src: "https://x/y.png", width: 8 })]);
    const count = field => nodes(JSON.parse(JSON.stringify(tree))).filter(n => field in n).length;   // as it goes to the host
    return { label: count("label"), img: count("img") };
};
const phone = { contract: 1, platform: "ios", client: "react-native", arch: "arm64", features: { toast: "yes" } };
check("a desktop core from before hostInfo", await trees(), { label: 0, img: 0 });
check("a desktop core", await trees({ contract: 1, platform: "windows", arch: "x64" }), { label: 0, img: 0 });
check("a phone: a button's name and a picture's address", await trees(phone), { label: 1, img: 1 });
done();

// Node test: StickerPaste and the stickerToDraft hook it answers (js/cinder.js, asked by
// ui/composer_sticker.cpp when Phoenix would send a picked sticker at once). The native side runs in
// test/composersticker_native_test.cpp.
// Run: node runtime/test/stickerpaste_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const enabled = { StickerPaste: false };
const told = [];   // __native.stickersWanted: without a plugin the core never waits for JavaScript here
const C = bootCinder({ stickersWanted: b => { told.push(b); }, pluginEnabled: n => enabled[n] ?? false, dataLoad: () => "{}", dataSave: () => {} }, { allowErrors: /stickerToDraft/ });
const [{ default: Plugin }] = await bundle(["plugins/stickerPaste/index.ts"]);
C.sync();

check("named as Vencord's", Plugin.name, "StickerPaste");
check("off: Phoenix decides", C.stickerToDraft("200"), false);
check("off: the core isn't told to ask", told, []);
enabled.StickerPaste = true;
C.sync();
check("on: the message box", C.stickerToDraft("200"), true);
check("on: the core asks", told, [true]);

const answer = Plugin.stickerToDraft;
const asked = [];
Plugin.stickerToDraft = (...a) => { asked.push(a); return "yes"; };
check("only true counts", C.stickerToDraft("200"), false);
check("asked with the channel", asked, [["200"]]);
Plugin.stickerToDraft = () => { throw new Error("test"); };
check("a plugin that throws: Phoenix decides", C.stickerToDraft("200"), false);
Plugin.stickerToDraft = answer;

enabled.StickerPaste = false;
C.sync();
check("off again: Phoenix decides", C.stickerToDraft("200"), false);
check("off again: the core doesn't ask", told, [true, false]);
done();

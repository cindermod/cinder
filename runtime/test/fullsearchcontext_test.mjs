// Node test: FullSearchContext. A search result's menu gets Discord's Copy Text, with the text of the
// message from the search answer, and the ordinary message menu doesn't get a second one.
// Run: node runtime/test/fullsearchcontext_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { R, bootCinder, bundle, check, done } from "./harness.mjs";

const copies = [];
let enabled = true;
const C = bootCinder({ now: () => 1000, pluginEnabled: () => enabled, copy: text => { copies.push(text); return true; } });
await bundle("plugins/fullSearchContext/index.tsx");
C.sync();
const menu = id => JSON.parse(C.navMenu("search-result", id, "7"));
const message = (id, content) => ({ id, channel_id: "7", content, author: { id: "2", username: "alice" } });

check("a result Cinder knows only the id of: no item", menu("9"), []);
C.http("res:GET /channels/:id/messages/search", "/channels/7/messages/search?content=hello", 200,
    JSON.stringify({ messages: [[message("9", "hello **you**")], [message("10", "")]] }));
check("Copy Text on a result", menu("9").map(i => [i.plugin, i.label, i.icon, i.disabled]), [["FullSearchContext", "Copy Text", "Copy", false]]);
check("opening the menu copies nothing", copies, []);
C.menuAction("FullSearchContext", "search-result|" + menu("9")[0].id);
check("it copies the text as it was written", copies, ["hello **you**"]);
check("a result without text: no item", menu("10"), []);
check("the ordinary message menu keeps Discord's own", C.messageMenu("FullSearchContext", JSON.stringify(message("9", "hello"))), null);
enabled = false;
C.sync();
check("plugin off: no item", menu("9"), []);

const native = fs.readFileSync(path.join(R, "ui/nav_menus.cpp"), "utf8");
check("native: a result's menu asks for them, with the message and its channel", /append_a\(\(void\*\)a1, Ctx\{"search-result", message, channel\}\);/.test(native), true);

done();

// PreviewMessage uses the current draft, but only within the original chat and login.
import { bootCinder, bundle, check, done } from "./harness.mjs";

let held = false, draft = "first", reads = 0;
const previews = [];
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true,
    changesHeld: () => held,
    draftText: () => { reads++; return draft; },
    inject: frame => { previews.push(JSON.parse(frame).d.content); },
});
const { default: Plugin } = await bundle("plugins/previewMessage/index.tsx");
C.sync();
function ready(id) {
    C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id, username: "test" }, guilds: [] } }));
    C.setSelected("10");
}
const button = () => Plugin.chatBarButton.render({ channel: { id: "10" }, isAnyChat: true, isEmpty: false });
ready("1");
const old = button().props.onClick;
draft = "new text";
old({});
check("preview uses the latest draft", previews, ["new text"]);
const before = reads;
C.setSelected("11");
old({});
ready("2");
old({});
check("a stale click never reads another draft", [reads, previews.length], [before, 1]);
const current = button().props.onClick;
held = true;
current({});
check("no button while the login is ambiguous", button(), null);
held = false;
draft = "";
current({});
check("nothing added for an empty or ambiguous draft", previews.length, 1);
draft = "second";
current({});
check("new login can preview its own draft", previews, ["new text", "second"]);
done();

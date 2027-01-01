// Node test: switching on or off any plugin that changes the member list's rows has the list built again. Phoenix keeps
// the rows it made until it is told (__native.decorationsChanged, ui/member_row.cpp), so a plugin that says nothing leaves
// its icon, name, colour or crown there. Run: node runtime/test/memberlistredraw_test.mjs (needs tools/npm install).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const on = new Set();
let told = 0;
const C = bootCinder({
    now: () => 1000, pluginEnabled: name => on.has(name), iconMarker: () => "", dataLoad: () => "{}", dataSave: () => {},
    decorationsChanged: canWait => { if (!canWait) told++; },
});
const ours = { ForceOwnerCrown: "forceOwnerCrown/index.ts", IrcColors: "ircColors/index.ts", EditUsers: "editUsers/index.tsx",
    PlatformIndicators: "platformIndicators/index.tsx", UserVoiceShow: "userVoiceShow/index.tsx" };
await bundle(Object.values(ours).map(file => "plugins/" + file));

// A plugin of somebody's own, with one hook each
const hooks = {
    renderMemberListDecorator: () => "x",
    listUserName: () => "x",
    userColor: kind => kind === "memberList" ? "#ff0000" : undefined,
};
const own = Object.keys(hooks).map(hook => "Own " + hook);
for (const [hook, fn] of Object.entries(hooks)) C.definePlugin({ name: "Own " + hook, description: "", authors: [], [hook]: fn });
C.sync();

const changed = (name, state) => {
    told = 0;
    state ? on.add(name) : on.delete(name);   // as from settings.json: nothing else tells
    C.sync();
    return told > 0;
};
for (const name of [...Object.keys(ours), ...own])
    check(name, [changed(name, true), changed(name, false)], [true, true]);
done();

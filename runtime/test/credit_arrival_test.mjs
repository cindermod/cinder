// A lookup may finish just before sign-in becomes uncertain. Hold its final callback
// separately from the REST queue so the test does not depend on microtask timing.
import { bundle, check, done } from "./harness.mjs";

const id = "100000000000000001";
let now = 0, generation = 0, certain = true, calls = 0, scheduled = 0;
let provider, answer, refuse;
globalThis.__native = { now: () => now };
const C = globalThis.__cinder = {
    unowned: fn => fn,
    accountCertain: () => certain,
    accountGeneration: () => generation,
    h: (_, props) => props,
    uiSchedule: () => scheduled++,
};
globalThis.creditStubs = {
    addSlotProvider: fn => { provider = fn; },
    fetchUser: () => {
        calls++;
        return new Promise((resolve, reject) => { answer = resolve; refuse = reject; });
    },
};
await bundle("cinder/credits", { plugins: [{
    name: "credit-stubs",
    setup(build) {
        build.onResolve({ filter: /^(cinder\/(stores|userLook|ui)|@components\/UserLook)$/ }, () => ({ path: "mock", namespace: "credit" }));
        build.onLoad({ filter: /.*/, namespace: "credit" }, () => ({ contents: `
            export const { addSlotProvider, fetchUser } = globalThis.creditStubs;
            export const UserStore = { getUser: () => globalThis.creditStubs.local };
            export const UserAvatar = null, StyledName = null;
            export function removeSlotProvider() {}
        ` }));
    },
}] });

const settle = () => new Promise(resolve => setImmediate(resolve));
const show = () => provider().get("credit:0:name")?.().user.username;
C.prepareCredits(id);
show();
certain = false;
answer({ id, username: "late" });
await settle();
now += 61_000;
check("no display or retry while uncertain", [show(), scheduled, calls], [undefined, 0, 1]);
certain = true;
check("retry after confirmation, without displaying the discarded reply", [show(), calls], [undefined, 2]);
answer({ id, username: "fresh" });
await settle();
check("only the confirmed answer appears", [show(), scheduled], ["fresh", 1]);

generation++;
show();
refuse({ status: 403 });
await settle();
now += 601_000;
check("a refusal stays final", [show(), calls], [undefined, 3]);
generation++;
show();
generation++;
answer({ id, username: "obsolete" });
await settle();
check("a switch discards the old reply", [show(), scheduled, calls], [undefined, 1, 5]);
for (let i = 0; i < 2; i++) {
    certain = false;
    answer({ id, username: "uncertain" });
    await settle();
    certain = true;
    now += 61_000;
    check("at most one retry, pass " + (i + 1), [show(), calls], [undefined, 6]);
}
generation++;
show();
refuse({ status: 0, paused: true, transient: true });
await settle();
now += 59_999;
check("a full local queue does not cause a burst", [show(), calls], [undefined, 7]);
now++;
check("one chance after the local queue fills", [show(), calls], [undefined, 8]);
refuse({ status: 0, paused: true, transient: true });
await settle();
now += 120_000;
check("no loop when the queue stays full", [show(), calls], [undefined, 8]);
generation++;
show();
refuse({ status: 0, paused: true, transient: false });
await settle();
now += 3_601_000;
check("a shared refusal is final even after the pause ends", [show(), calls], [undefined, 9]);
generation++;
show();
answer({ id, username: "known", avatar: "old", globalName: "Original", avatarDecorationData: { asset: "old" }, displayNameStyles: { font_id: 1 } });
await settle();
const card = () => provider().get("credit:0:avatar")?.().user;
globalThis.creditStubs.local = { id, avatar: "new" };
check("a partial user without a username updates the picture", [show(), card().avatar, card().globalName], ["known", "new", "Original"]);
globalThis.creditStubs.local = { id, avatar: null, avatar_decoration_data: null, avatarDecorationData: null,
    display_name_styles: null, displayNameStyles: null, global_name: null, globalName: null };
const removed = card();
check("a partial user can remove pictures, styles and a display name",
    [removed.username, removed.avatar, removed.avatarDecorationData, removed.displayNameStyles, removed.globalName],
    ["known", null, null, null, null]);
globalThis.creditStubs.local = { id, username: "deleted_user_123" };
check("a deleted user stays hidden", [show(), card(), calls], [undefined, undefined, 10]);
done();

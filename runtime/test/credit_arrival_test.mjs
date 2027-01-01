// A lookup may finish just before sign-in becomes uncertain. Hold its final callback
// separately from the REST queue so the test does not depend on microtask timing.
import { bundle, check, done } from "./harness.mjs";

const id = "100000000000000001";
let now = 0, generation = 0, certain = true, calls = 0, scheduled = 0;
let provider, answer, refuse, lost, changed;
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
    onLoginLost: fn => { lost = fn; return () => { lost = undefined; }; },
    onAccountsChange: fn => { changed = fn; return () => { changed = undefined; }; },
    fetchUser: () => {
        calls++;
        return new Promise((resolve, reject) => { answer = resolve; refuse = reject; });
    },
};
await bundle("cinder/credits", { plugins: [{
    name: "credit-stubs",
    setup(build) {
        build.onResolve({ filter: /^(cinder\/(accounts|stores|userLook|ui)|@components\/UserLook)$/ }, () => ({ path: "mock", namespace: "credit" }));
        build.onLoad({ filter: /.*/, namespace: "credit" }, () => ({ contents: `
            export const { addSlotProvider, fetchUser, onLoginLost, onAccountsChange } = globalThis.creditStubs;
            export const UserStore = { getUser: () => globalThis.creditStubs.local };
            export const UserAvatar = null, StyledName = null;
            export function removeSlotProvider() {}
        ` }));
    },
}] });

const settle = () => new Promise(resolve => setImmediate(resolve));
const name = () => provider().get("credit:0:name")?.().user.username;
// ---- a start asks nobody: only the open page does
C.prepareCredits(id);
check("at a start: nobody is asked", [name(), calls], [undefined, 0]);
now += 3_601_000;
changed();
check("nor later, while the page stays closed", [name(), calls], [undefined, 0]);
globalThis.creditStubs.local = { id, username: "known", avatar: "a" };
check("somebody who is known already is ready without a request", [name(), calls], ["known", 0]);
globalThis.creditStubs.local = undefined;
generation++;
scheduled = 0;
C.creditsShown();
check("the page opens: the cards are made again at once", scheduled, 1);
check("... and who is missing is asked for, once", [name(), name(), calls], [undefined, undefined, 1]);
C.creditsShown();
check("drawing the page again changes nothing", [scheduled, calls], [1, 1]);
generation++;
check("another account: nobody is asked until the page is seen again", [name(), calls], [undefined, 1]);
scheduled = calls = 0;

// ---- the page is open from here on
const show = () => {
    const before = scheduled;
    C.creditsShown();
    scheduled = before;
    return name();
};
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

const cards = () => [...provider().keys()];
const both = ["credit:0:avatar", "credit:0:name"];
check("older desktop without capability information", cards(), both);
C.host = { full: () => false, has: feature => feature !== "image.paint" };
check("a desktop without pictures still prepares the name", cards(), ["credit:0:name"]);
C.host = { full: () => false, has: () => true };
check("pictures becoming available reuse the lookup", [cards(), calls], [both, 2]);
C.host = { full: () => true, has: () => false };
check("a host that draws its own pictures keeps the avatar", cards(), both);
delete C.host;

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
globalThis.creditStubs.local = undefined;
const trimmed = card();
check("trimming the local store never restores removed details",
    [trimmed?.avatar, trimmed?.avatarDecorationData, trimmed?.displayNameStyles, trimmed?.globalName],
    [null, null, null, null]);
globalThis.creditStubs.local = { id, username: "deleted_user_123" };
check("a deleted user stays hidden", [show(), card(), calls], [undefined, undefined, 10]);
globalThis.creditStubs.local = undefined;
check("a deleted user stays hidden after trimming", [show(), calls], [undefined, 10]);
generation++;
globalThis.creditStubs.local = { id, username: "here", avatar: "new", global_name: "Here", globalName: "Here",
    avatar_decoration_data: null, display_name_styles: null };
show();
globalThis.creditStubs.local = undefined;
check("a complete card survives trimming without a request", [show(), card()?.avatar, calls], ["here", "new", 10]);
globalThis.creditStubs.local = { id, avatar: "later" };
check("new fragments after trimming still update the same card", [show(), card()?.avatar, calls], ["here", "later", 10]);
globalThis.creditStubs.local = undefined;
certain = false;
check("do not show cached details during a switch", show(), undefined);
generation++;
certain = true;
check("the next account starts fresh", [show(), calls], [undefined, 11]);
answer({ id, username: "back", avatar: "before" });
await settle();
certain = false;
globalThis.creditStubs.local = { id, username: "deleted_user_456" };
show();
globalThis.creditStubs.local = undefined;
certain = true;
check("same-account resume cannot restore a deleted profile", [show(), calls], [undefined, 11]);
generation++;
show();
answer({ id, username: "visible", avatar: "before" });
await settle();
globalThis.creditStubs.local = { id, avatar: "after" };
show();
certain = false;
globalThis.creditStubs.local = { id, avatar: null };
show();
globalThis.creditStubs.local = undefined;
certain = true;
check("same-account resume cannot restore a removed avatar", [show(), card()?.avatar, calls], ["visible", undefined, 12]);
generation++;
certain = false;
globalThis.creditStubs.local = { id, username: "unconfirmed", avatar: "old" };
check("a populated store is not a confirmed login", [show(), card(), calls], [undefined, undefined, 12]);
globalThis.creditStubs.local = undefined;
certain = true;
check("first sighting while uncertain cannot suppress the first lookup", [show(), calls], [undefined, 13]);
answer({ id, username: "confirmed", avatar: "new" });
await settle();
check("the first confirmed answer supplies both fields", [show(), card()?.avatar], ["confirmed", "new"]);
const before = scheduled;
globalThis.creditStubs.local = { id, username: "confirmed", avatar: "new" };
certain = false;
lost?.();
check("sign-out schedules clearing the previous cards", [scheduled - before, provider().size, calls], [1, 0, 13]);
changed?.();
check("account changes redraw even without a new READY", [scheduled - before, provider().size], [2, 0]);
globalThis.creditStubs.local = undefined;
certain = true;
changed?.();
check("the same login can recover without a new request", [scheduled - before, show(), calls], [3, "confirmed", 13]);
certain = false;
globalThis.creditStubs.local = { id, username: "different" };
check("a conflicting name remains hidden", show(), undefined);
globalThis.creditStubs.local = undefined;
certain = true;
check("a conflicting name cannot revive the old one", [show(), calls], [undefined, 13]);
C.prepareCredits("");
check("no credit listeners left when the list is removed", [!!lost, !!changed], [false, false]);
done();

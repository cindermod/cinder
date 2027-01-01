// The credit window reads these slots synchronously on its first frame. Keep the four
// cards warm between visits. Use the same account checks, cache and queue as UserUtils.
import { UserAvatar, StyledName } from "@components/UserLook";
import { onAccountsChange } from "cinder/accounts";
import { UserStore, onLoginLost } from "cinder/stores";
import { fetchUser } from "cinder/userLook";
import { addSlotProvider, removeSlotProvider } from "cinder/ui";

const C = globalThis.__cinder;
let people = "", generation = -1;
let shownTo = -1;   // the sign-in that saw the credits: nobody is looked up for a page that wasn't opened
let answers = new Map();
const seen = new Map();
const picturesById = new Map();

// The store can evict people between passes. Keep just the four cards' local
// fields so a trim cannot uncover an older lookup or undo an explicit removal.
const fields = [
    ["username", "username"], ["avatar", "avatar"], ["discriminator", "discriminator"],
    ["global_name", "globalName"], ["avatar_decoration_data", "avatarDecorationData"],
    ["display_name_styles", "displayNameStyles"],
];

function remember(id, user, certain) {
    if (!user) return seen.get(id);
    const card = seen.get(id) ?? { id };
    if (user.username?.startsWith("deleted_user_")) {
        // Do not fall back to any previous lookup, even after a same-account resume.
        if (!card.deleted) answers.set(id, { user: null, retryAt: Infinity });
        seen.set(id, { id, deleted: true });
        return seen.get(id);
    }
    if (card.deleted) {
        if (!certain || !user.username) return card;
        delete card.deleted;
    }
    for (const [raw, key] of fields) {
        if (user[raw] === undefined) continue;
        const value = user[raw] === null ? null : user[key];
        if (certain) card[key] = value;
        // While switching accounts, only invalidate conflicting details. Never
        // remember the new values until the store confirms who is signed in.
        else {
            const cached = key in card ? card[key] : answers.get(id)?.user?.[key];
            if (cached !== undefined && value !== cached) {
                if (answers.get(id)?.user) card[key] = undefined;
                else delete card[key];
            }
        }
    }
    seen.set(id, card);
    return card;
}

function creditUser(id) {
    const current = UserStore.getUser(id);
    const certain = C.accountCertain();
    const local = remember(id, current, certain);
    // A logout leaves the old user store populated until the next READY.
    if (!certain) return;
    if (local?.deleted) return;
    if (local?.username && local.globalName !== undefined && local.avatar !== undefined &&
        local.avatarDecorationData !== undefined && local.displayNameStyles !== undefined) return local;
    // One basic user lookup per missing card, never /profile. A timeout or service
    // outage gets one more chance after the shared backoff. Never repeat a refusal.
    const previous = answers.get(id);
    if (shownTo === C.accountGeneration() && (!previous || previous.retryAt <= globalThis.__native.now())) {
        const pending = answers;
        const entry = { user: null, retryAt: Infinity };
        pending.set(id, entry);
        void fetchUser(id).then(user => {
            if (pending !== answers || generation !== C.accountGeneration()) return;
            if (user?.id !== id || !user.username || user.username.startsWith("deleted_user_")) return;
            // The account can become uncertain between the shared lookup and this callback.
            // Discard the result and allow one more attempt after sign-in, just as for an outage.
            if (!C.accountCertain()) {
                if (!previous) entry.retryAt = globalThis.__native.now() + 60_000;
                return;
            }
            entry.user = user;
            // Start fetching the pictures on the next frame, without waiting for the periodic pass.
            C.uiSchedule(true, "CREDIT_READY");
        }).catch(error => {
            const temporary = error?.paused ? error.transient : !error?.twoAccounts &&
                (error?.status === 0 || error?.status === 408 || error?.status >= 500);
            if (!previous && temporary) entry.retryAt = globalThis.__native.now() + 60_000;
        });
    }
    const user = answers.get(id)?.user;
    if (!user || !local) return user ?? local;
    return { ...user, ...local };
}

const cards = C.unowned(() => {
    if (generation !== C.accountGeneration()) {
        generation = C.accountGeneration();
        seen.clear();
        picturesById.clear();
        answers = new Map();
    }
    const slots = new Map();
    // Desktop hosts without image decoding still show styled names. Recheck on
    // each pass so a host that gains picture support can warm the avatars too.
    const pictures = C.host?.full?.() || C.host?.has?.("image.paint") !== false;
    people.split(",").forEach((id, index) => {
        if (!/^[0-9]{17,20}$/.test(id) || index >= 4) return;
        const user = creditUser(id);
        if (!user?.username || user.username.startsWith("deleted_user_")) return;
        if (!picturesById.has(id)) picturesById.set(id, {});
        const credit = picturesById.get(id);
        if (pictures) slots.set(`credit:${index}:avatar`, () => C.h(UserAvatar, { user, size: 56, fallback: null, credit }));
        slots.set(`credit:${index}:name`, () => C.h(StyledName, { user, style: { fontSize: 18, fontWeight: 700 } }));
    });
    return slots;
});

let unsubscribe;
const refresh = C.unowned(() => C.uiSchedule(true, "CREDIT_READY"));

// The page with the credits is drawn (ui/native_page.cpp, at most once a second).
C.creditsShown = () => {
    if (shownTo === C.accountGeneration()) return;
    shownTo = C.accountGeneration();
    refresh();
};

// At the start: the cards of those who are known already. Discord is only asked for the others after creditsShown.
C.prepareCredits = ids => {
    if (people === ids) return;
    if (people) {
        unsubscribe();
        unsubscribe = undefined;
        removeSlotProvider(cards);
    }
    people = ids;
    picturesById.clear();
    seen.clear();
    answers = new Map();
    // The regular one-second pass also picks up new images and people seen in chat.
    if (people) {
        const lost = onLoginLost(refresh), changed = onAccountsChange(refresh);
        unsubscribe = () => { lost(); changed(); };
        addSlotProvider(cards, type => type === "READY" || type === "RESUMED" || type === "USER_UPDATE" || type === "CREDIT_READY");
    }
};

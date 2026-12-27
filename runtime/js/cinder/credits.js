// The credit window reads these slots synchronously on its first frame. Keep the four
// cards warm between visits. Use the same account checks, cache and queue as UserUtils.
import { UserAvatar, StyledName } from "@components/UserLook";
import { UserStore } from "cinder/stores";
import { fetchUser } from "cinder/userLook";
import { addSlotProvider, removeSlotProvider } from "cinder/ui";

const C = globalThis.__cinder;
let people = "", generation = -1;
let answers = new Map();

function creditUser(id) {
    const local = UserStore.getUser(id);
    if (local?.username?.startsWith("deleted_user_")) return;
    if (local?.username && local.global_name !== undefined && local.avatar !== undefined && local.avatar_decoration_data !== undefined &&
        local.display_name_styles !== undefined) return local;
    if (!C.accountCertain()) return local;
    // One basic user lookup per missing card, never /profile. A timeout or service
    // outage gets one more chance after the shared backoff. Never repeat a refusal.
    const previous = answers.get(id);
    if (!previous || previous.retryAt <= globalThis.__native.now()) {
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
    const user = answers.get(id).user;
    if (!user || !local) return user ?? local;
    // Later gateway updates win, including a deliberate removal (null).
    // A partial update can change the avatar without repeating the username.
    return { ...user, ...local,
        username: local.username ?? user.username,
        avatar: local.avatar === undefined ? user.avatar : local.avatar,
        avatarDecorationData: local.avatar_decoration_data === undefined ? user.avatarDecorationData : local.avatarDecorationData,
        displayNameStyles: local.display_name_styles === undefined ? user.displayNameStyles : local.displayNameStyles,
        globalName: local.global_name === undefined ? user.globalName : local.globalName,
    };
}

const cards = C.unowned(() => {
    if (generation !== C.accountGeneration()) {
        generation = C.accountGeneration();
        answers = new Map();
    }
    const slots = new Map();
    people.split(",").forEach((id, index) => {
        if (!/^[0-9]{17,20}$/.test(id) || index >= 4) return;
        const user = creditUser(id);
        if (!user?.username || user.username.startsWith("deleted_user_")) return;
        slots.set(`credit:${index}:avatar`, () => C.h(UserAvatar, { user, size: 56, fallback: null, preloadDecoration: true }));
        slots.set(`credit:${index}:name`, () => C.h(StyledName, { user, style: { fontSize: 18, fontWeight: 700 } }));
    });
    return slots;
});

C.prepareCredits = ids => {
    if (people === ids) return;
    if (people) removeSlotProvider(cards);
    people = ids;
    answers = new Map();
    // The regular one-second pass also picks up new images and people seen in chat.
    if (people) addSlotProvider(cards, type => type === "READY" || type === "USER_UPDATE" || type === "CREDIT_READY");
};

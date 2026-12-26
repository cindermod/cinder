// The credit window reads these slots synchronously on its first frame. Keep the four
// cards warm between visits. Use only profiles Discord already supplied to the store.
import { UserAvatar, StyledName } from "@components/UserLook";
import { UserStore } from "cinder/stores";
import { addSlotProvider, removeSlotProvider } from "cinder/ui";

const C = globalThis.__cinder;
let people = "";

const cards = C.unowned(() => {
    const slots = new Map();
    people.split(",").forEach((id, index) => {
        const user = UserStore.getUser(id);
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
    // The regular one-second pass also picks up new images and people seen in chat.
    if (people) addSlotProvider(cards, type => type === "READY" || type === "USER_UPDATE");
};

// The people in the window that opens from their name on Cinder's page (ui/native_page.cpp credit_modal), as
// Discord shows them: their avatar and their name, each in a slot. The native side draws a letter and
// Cinder's own name for them while a slot is empty. It stays empty for somebody Discord hasn't loaded by itself (a friend,
// a member it has shown, an author of a message) and until the picture is there. Nobody is asked for here: no request for a window
// that is only nice to look at.
import { UserAvatar, StyledName } from "@components/UserLook";
import { UserStore } from "cinder/stores";
import { addSlotRenderer, removeSlotRenderer } from "cinder/ui";

const C = globalThis.__cinder;
const shown = new Map();   // the credit's number -> what closes it

C.creditShown = (index, id, open) => {
    shown.get(index)?.();
    shown.delete(index);
    if (!open) return;
    const known = draw => C.unowned(() => {
        const user = UserStore.getUser(id);
        // A deleted account is still there, under a name that says so.
        return user?.username && !user.username.startsWith("deleted_user_") && draw(user);
    });
    const slots = {
        [`credit:${index}:avatar`]: known(user => C.h(UserAvatar, { user, size: 56, fallback: null })),
        [`credit:${index}:name`]: known(user => C.h(StyledName, { user, style: { fontSize: 18, fontWeight: 700 } })),
    };
    for (const [slot, render] of Object.entries(slots)) addSlotRenderer(slot, render);
    shown.set(index, () => { for (const [slot, render] of Object.entries(slots)) removeSlotRenderer(slot, render); });
};

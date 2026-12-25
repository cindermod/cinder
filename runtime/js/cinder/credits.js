// The people in the window that opens from their name on Cinder's page (ui/native_page.cpp credit_modal), as
// Discord shows them: their avatar and their name, each in a slot. The native side draws a letter and
// Cinder's own name for them while a slot is empty. It stays empty without a connection, for an id Discord doesn't
// know and until the picture is there. Asked for when the window opens, never before.
import { UserAvatar, StyledName } from "@components/UserLook";
import { fetchUserLook } from "cinder/userLook";
import { addSlotRenderer, removeSlotRenderer, schedule } from "cinder/ui";

const C = globalThis.__cinder;
const shown = new Map();   // the credit's number -> what closes it

C.creditShown = (index, id, open) => {
    shown.get(index)?.();
    shown.delete(index);
    if (!open) return;
    let user;
    const slots = {
        [`credit:${index}:avatar`]: C.unowned(() => user && C.h(UserAvatar, { user, size: 56, fallback: null })),
        [`credit:${index}:name`]: C.unowned(() => user && C.h(StyledName, { user, style: { fontSize: 18, fontWeight: 700 } })),
    };
    for (const [slot, render] of Object.entries(slots)) addSlotRenderer(slot, render);
    shown.set(index, () => { for (const [slot, render] of Object.entries(slots)) removeSlotRenderer(slot, render); });
    fetchUserLook(id).then(look => {
        // A deleted account is still there, under a name that says so.
        if (!look || look.username.startsWith("deleted_user_")) return;
        user = look.user;
        schedule(true);
    });
};

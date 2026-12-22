// The rows of a server's member list: UserRow({ user, guildId, isOwner, ... }), which UsersFastList draws. Its
// label is a box with the name, the owner's crown, the server tag and so on; what plugins add goes to its end,
// and a crown that Discord leaves out goes behind the name.
// Other lists of people use the same row, without a guildId. Theirs stay as they are.
import { beside, lists } from "./lib/lists.js";
import { ui } from "./lib/ui.js";

const LISTS = "modules/main_tabs_v2/native/shared_components/user_list/";

export default cinder => {
    const row = lists(cinder);

    function Crown({ guildId, userId }) {
        const owner = row.useAnswer(`crown ${guildId}`, "crown", guildId);
        const { h, icon, part } = ui(cinder);
        const Icon = owner === userId && icon("Crown");
        return Icon ? h(Icon, { size: "xs", color: part("tokens").colors.TEXT_FEEDBACK_WARNING }) : null;
    }

    return {
        late: true,   // it loads when a member list is first opened
        several: true,
        on: row.on,
        module(exports, { path }) {
            if (path === `${LISTS}UsersFastList.tsx`) row.list(exports, "UsersFastList");
            if (path !== `${LISTS}UserRow.tsx`) return;
            const hooked = row.component(exports, "default", (tree, { user, guildId, isOwner = false }) => {
                if (!user || !guildId) return undefined;
                const text = row.names.wants("text") && row.h(row.After, { key: "cinder", id: `${guildId} ${user.id}`, question: ["text", guildId, user.id, !!isOwner] });
                const crown = row.names.wants("crown") && !isOwner && row.h(Crown, { key: "cinder-crown", guildId, userId: user.id });
                // Not a name of Discord's: something else that uses the row has put its own there.
                const isName = p => p.lineClamp === 1 && (p.userId === user.id || typeof p.children === "string");
                const label = beside(cinder, tree.props.label, isName, text, crown);
                return label && ui(cinder).React.cloneElement(tree, { label });
            });
            if (hooked) cinder.ready(); else cinder.missing();
        },
    };
};

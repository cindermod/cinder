// The colour of names that Discord draws in the colour of the text around them. It reaches:
//   voice       the people under a voice channel in the channel list: VoiceUserNameItem({ user, guildId })
//   typing      the names in the line above the message box (lib/typing.js)
//   roleHeader  the title of a group in the member list, "Admins — 5": GuildChannelUserList({ guildId })
//   mention     "@name" in a message: parseMessageMarkup(message, ...), which makes what the chat draws natively
// lib/colour.js keeps them readable, and leaves them to users who have role colours in names switched on.
import { isLight, readable, showsRoleColours } from "./lib/colour.js";
import { put, rows } from "./lib/rows.js";
import { PATH as TYPING, typing } from "./lib/typing.js";
import { ui } from "./lib/ui.js";

const LISTS = "modules/main_tabs_v2/native/shared_components/user_list/";

export default cinder => {
    let answers = 0;   // goes up with every change, for what isn't drawn by React
    const row = rows(cinder, () => { answers++; });
    const wanted = () => row.names.wants() && showsRoleColours(cinder);
    const colour = answer => readable(answer, isLight(cinder));

    // ---- people in a voice channel, titles in the member list ----
    function Coloured({ id, question, element }) {
        const answer = row.useAnswer(id, ...question);
        return answer ? ui(cinder).React.cloneElement(element, { style: [element.props.style, { color: colour(answer) }] }) : element;
    }
    const voice = (tree, { user, guildId }) => user && guildId && put(cinder, tree, p => p.lineClamp === 1 && Array.isArray(p.children) && typeof p.children[0] === "string",
        element => row.h(Coloured, { key: "name", element, id: `voice ${guildId} ${user.id}`, question: ["voice", guildId, user.id, element.props.children[0]] }), 1);

    function Title({ guildId, name, text }) {
        const answer = row.useAnswer(`role ${guildId} ${name}`, "roleHeader", guildId, "", name);
        return answer ? row.h(ui(cinder).RN.Text, { style: { color: colour(answer) } }, text) : text;
    }
    // The list asks for a section again and again while it scrolls. It gets the same function and the same
    // element for the same title each time, or it would draw all titles again.
    const sections = new WeakMap();
    function sectionsOf(original, guildId) {
        if (sections.has(original)) return sections.get(original);
        const titles = new Map();
        const changed = function () {
            const section = original.apply(this, arguments);
            const text = section && section.type === "section" && section.props && section.props.title;
            const end = typeof text === "string" ? text.lastIndexOf(" — ") : -1;
            if (end < 1) return section;
            if (!titles.has(text)) titles.set(text, row.h(Title, { guildId, name: text.slice(0, end), text }));
            return Object.assign({}, section, { props: Object.assign({}, section.props, { title: titles.get(text) }) });
        };
        sections.set(original, changed);
        return changed;
    }
    const memberList = (tree, { guildId }) => guildId && put(cinder, tree, p => typeof p.getSectionProps === "function" && typeof p.getItemProps === "function",
        list => ui(cinder).React.cloneElement(list, { getSectionProps: sectionsOf(list.props.getSectionProps, guildId) }), 2);

    // ---- mentions ----
    // The text of a message is a tree of { type, content }. A mention of a user is { type: "mention", userId,
    // guildId, content: [{ type: "text", content: "@name" }] }; one of a role also has the role's colour, in
    // these three fields. Discord keeps its trees, so ours are copies, made once until a colour changes.
    const made = new WeakMap();
    function mentions(nodes) {
        let changed = false;
        const out = nodes.map(node => {
            if (!node || typeof node !== "object") return node;
            if (Array.isArray(node)) {   // an entry of a list
                const inside = mentions(node);
                if (inside !== node) changed = true;
                return inside;
            }
            if (node.type === "mention" && node.userId && node.guildId && !node.roleId) {
                const text = Array.isArray(node.content) && node.content[0] && node.content[0].content;
                const answer = typeof text === "string" && row.names.get(`mention ${node.guildId} ${node.userId}`, "mention", node.guildId, node.userId, text.replace(/^@/, ""));
                if (!answer) return node;
                changed = true;
                const colorString = colour(answer), color = parseInt(colorString.slice(1), 16);
                return Object.assign({}, node, { color, colorString, roleColor: color });
            }
            let copy;
            for (const key of ["content", "items"]) {
                if (!Array.isArray(node[key])) continue;
                const inside = mentions(node[key]);
                if (inside !== node[key]) copy = Object.assign(copy || Object.assign({}, node), { [key]: inside });
            }
            if (copy) changed = true;
            return copy || node;
        });
        return changed ? out : nodes;
    }
    function markup(exports) {
        const original = cinder.value(exports, "parseMessageMarkup");
        if (typeof original !== "function") return false;
        cinder.replace(exports, "parseMessageMarkup", function () {
            const parsed = original.apply(this, arguments);
            if (!wanted() || !parsed || !Array.isArray(parsed.content)) return parsed;
            try {
                const light = isLight(cinder), before = made.get(parsed);
                if (before && before.answers === answers && before.light === light) return before.out;
                const content = mentions(parsed.content);
                const out = content === parsed.content ? parsed : Object.assign({}, parsed, { content });
                made.set(parsed, { answers, light, out });
                return out;
            } catch (e) { row.failed(); return parsed; }
        });
        return true;
    }

    return {
        late: true,   // each place loads when it is first shown
        several: true,
        on: row.on,
        module(exports, { path }) {
            const place = {
                [TYPING]: () => typing(cinder, exports, path, "colour", row),
                "modules/guild_sidebar/native/VoiceUserNameItem.tsx": () => row.component(exports, "default", voice, wanted),
                [`${LISTS}GuildChannelUserList.tsx`]: () => row.component(exports, "default", memberList, wanted),
                "modules/messages/native/renderer/MarkupParsers.tsx": () => markup(exports),
            }[path];
            // Any place is worth having. One that changed only loses its own colours.
            if (place) if (place()) cinder.ready(); else cinder.report("colour-place");
            if (path === "modules/channel_list_v2/native/RedesignChannelList.tsx" || path === `${LISTS}GuildChannelUserList.tsx`) row.list(exports, "default");
        },
    };
};

// The colour of names that Discord draws in the colour of the text around them. It reaches:
//   voice       the people under a voice channel in the channel list: VoiceUserNameItem({ user, guildId })
//   typing      the names in the line above the message box (lib/typing.js)
//   roleHeader  the title of a group in the member list, "Admins — 5": GuildChannelUserList({ guildId })
//   mention     "@name" in a message of a chat (lib/rows.js), which the chat draws natively
// lib/colour.js keeps them readable, and leaves them to users who have role colours in names switched on.
import { isLight, readable, showsRoleColours } from "./lib/colour.js";
import { lists, put } from "./lib/lists.js";
import { rows } from "./lib/rows.js";
import { PATH as TYPING, typing } from "./lib/typing.js";
import { ui } from "./lib/ui.js";

const LISTS = "modules/main_tabs_v2/native/shared_components/user_list/";

export default cinder => {
    const chat = rows(cinder), mentioned = new Map();   // key of a mention -> the messages that have it
    const row = lists(cinder, {
        changed(keys) {
            answers++;
            const ids = new Set(keys.flatMap(key => [...mentioned.get(key) || []]));
            if (ids.size) chat.again([...ids]);
        },
        started: () => chat.ask(),
    });
    let answers = 0;   // goes up with every change
    const wanted = () => row.names.wanted && showsRoleColours(cinder);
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
    const REMEMBERED = 500;   // people
    function mention(node, message) {
        const text = Array.isArray(node.content) && node.content[0] && node.content[0].content;
        if (typeof text !== "string") return node;
        const key = `mention ${node.guildId} ${node.userId}`;
        const messages = mentioned.get(key) || new Set();
        messages.add(message);
        mentioned.delete(key);
        mentioned.set(key, messages);
        if (mentioned.size > REMEMBERED) mentioned.delete(mentioned.keys().next().value);
        const answer = row.names.get(key, "mention", node.guildId, node.userId, text.replace(/^@/, ""));
        if (!answer) return node;
        const colorString = colour(answer), color = parseInt(colorString.slice(1), 16);
        return Object.assign({}, node, { color, colorString, roleColor: color });
    }
    // The same tree when there is nothing to change in it.
    function coloured(node, message) {
        if (!node || typeof node !== "object") return node;
        if (Array.isArray(node)) {
            const inside = node.map(n => coloured(n, message));
            return inside.some((n, i) => n !== node[i]) ? inside : node;
        }
        if (node.type === "mention") return node.userId && node.guildId && !node.roleId ? mention(node, message) : node;
        const content = coloured(node.content, message), items = coloured(node.items, message);
        return content === node.content && items === node.items ? node : Object.assign({}, node, { content }, items === undefined ? null : { items });
    }
    const made = new WeakMap();   // Discord's tree -> { out, answers, light }
    chat.add({
        wanted,
        change({ content }, { id }) {
            if (!Array.isArray(content)) return undefined;
            const light = isLight(cinder), before = made.get(content);
            if (before && before.answers === answers && before.light === light) return { content: before.out };
            const out = coloured(content, id);
            made.set(content, { out, answers, light });
            return { content: out };
        },
    });

    const PLACES = {
        [TYPING]: exports => typing(cinder, exports, TYPING, "colour", row),
        "modules/guild_sidebar/native/VoiceUserNameItem.tsx": exports => row.component(exports, "default", voice, wanted),
        [`${LISTS}GuildChannelUserList.tsx`]: exports => row.component(exports, "default", memberList, wanted),
    };
    let messages;
    return {
        late: true,   // each place loads when it is first shown
        several: true,
        on: row.on,
        module(exports, info) {
            const { path } = info;
            // Any place is worth having. One that changed only loses its own colours.
            const found = ok => { if (ok) cinder.ready(); else cinder.report("colour-place"); };
            if (messages === undefined) {
                messages = chat.look(exports, info);
                if (messages !== undefined) found(messages);
            }
            if (cinder.own(PLACES, path)) found(PLACES[path](exports));
            if (path === "modules/channel_list_v2/native/RedesignChannelList.tsx" || path === `${LISTS}GuildChannelUserList.tsx`) row.list(exports, "default");
        },
    };
};

// The typing text of the open chat: useTypingText({ channelId, guildId, typingUserIds }) makes it, for the line
// above the message box. text.typing changes the words in it and color.user the colours of its names, so
// the hook is here once. Both call typing(cinder, exports, path, "text" or "colour", their lists()) in module().
// It answers whether this was the module and could be hooked.
//
// The list of servers and forum posts use the same function for other chats. Plugins only know who types in the open
// one, so theirs stay as they are.
import { readable, isLight, showsRoleColours } from "./colour.js";
import { Inside } from "./parts.js";
import { ui } from "./ui.js";

export const PATH = "modules/chat/useTypingText.tsx";
const NAMED = 3;    // with more people it says "Several people are typing..."
const users = {};   // text, colour: their lists()
let hooked, cinder;

const store = path => cinder.value(cinder.find(path), "default");
const wants = (who, kind) => users[who] && (kind ? users[who].names.wants(kind) : users[who].names.wanted);

export function typing(of, exports, path, who, rows) {
    if (path !== PATH) return false;
    users[who] = rows;
    if (hooked !== exports) {
        cinder = of;
        const original = cinder.value(exports, "default");
        if (typeof original !== "function") return false;
        cinder.replace(exports, "default", function (props) {
            const text = original.apply(this, arguments);
            if (text === undefined || text === null || !wants("text") && !wants("colour")) return text;
            try { return change(props, text) || text; } catch (e) { rows.failed(); return text; }
        });
        hooked = exports;
    }
    return true;
}

function change({ channelId, guildId, typingUserIds }, text) {
    const selected = store("stores/SelectedChannelStore.tsx");
    if (!selected || selected.getChannelId() !== channelId) return undefined;
    const names = store("utils/NicknameUtils.tsx"), known = store("stores/UserStore.tsx");
    const people = typingUserIds.map(id => known.getUser(id)).filter(Boolean).map(user => ({ id: user.id, name: names.getName(guildId, channelId, user) }));
    if (people.length > NAMED) return wants("text", "several") ? ui(cinder).h(Several, { channelId, text }) : undefined;
    if (!wants("text", "some") && !wants("colour")) return undefined;
    const left = people.slice();
    const out = named(text, guildId || "", left, false);
    // Discord writes the names in bold, so each is a piece of its own. In a language that doesn't, they are
    // inside the sentence.
    return left.length < people.length ? out : named(text, guildId || "", left, true);
}

// Every piece that is a name gets an element of ours, each name once.
function named(node, guildId, left, inside) {
    const { h, React } = ui(cinder);
    if (Array.isArray(node)) return node.map(n => named(n, guildId, left, inside));
    if (typeof node === "string") {
        const i = left.findIndex(({ name }) => inside ? name && node.split(name).length === 2 : name === node);
        if (i < 0) return node;
        const [{ id, name }] = left.splice(i, 1);
        const element = h(Name, { key: `cinder-${id}`, id, name, guildId });
        if (!inside) return element;
        const [before, after] = node.split(name);
        return [named(before, guildId, left, true), element, named(after, guildId, left, true)];
    }
    const children = node && node.props && node.props.children;
    return children ? React.cloneElement(node, { children: named(children, guildId, left, inside) }) : node;
}

function Name({ id, name, guildId }) {
    const { h, RN } = ui(cinder);
    const text = users.text && users.text.useAnswer(`name:${id}`, "some", name);
    const colour = users.colour && users.colour.useAnswer(`typing:${guildId}:${id}`, "typing", guildId, id, name);
    const inside = text ? h(Inside, { cinder, answer: text, token: "interactive-text-default" }) : name;
    return colour && showsRoleColours(cinder) ? h(RN.Text, { style: { color: readable(colour, isLight(cinder)) } }, inside) : inside;
}

// Discord stops counting at four, so who types comes from its store: with a fifth the text is another one.
function Several({ channelId, text }) {
    const { h, React } = ui(cinder);
    const typists = store("stores/TypingStore.tsx");
    const who = () => Object.keys(typists.getTypingUsers(channelId) || {}).sort().join();
    const [now, set] = React.useState(who);
    React.useEffect(() => {
        const look = () => set(who());
        typists.addChangeListener(look);
        look();
        return () => typists.removeChangeListener(look);
    }, [channelId]);
    const answer = users.text.useAnswer("several", "several", now);
    return answer ? h(Inside, { cinder, answer, token: "interactive-text-default" }) : text;
}

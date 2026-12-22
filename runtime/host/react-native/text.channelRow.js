// The rows of a server's channels: TextChannel({ channel }) draws its name itself. Voice channels, stages and
// threads are a ChannelItem({ channel }), which hands a BaseChannelName({ name }) to BaseChannelItem.
import { Renamed } from "./lib/parts.js";
import { lists, put } from "./lib/lists.js";
import { ui } from "./lib/ui.js";

const TEXT = "modules/channel_list_v2/native/items/TextChannel.tsx";
const OTHERS = "modules/guild_sidebar/native/ChannelItem.tsx";
const LIST = "modules/channel_list_v2/native/RedesignChannelList.tsx";

export default cinder => {
    const row = lists(cinder);
    let found = false;

    // In place of the text with the name.
    function Name({ channelId, element }) {
        const answer = row.useAnswer(channelId, channelId, element.props.children);
        const { h, Boundary } = ui(cinder);
        return answer ? h(Boundary, { key: channelId, instead: element }, h(Renamed, { cinder, answer, element })) : element;
    }
    const isName = (p, e) => typeof p.children === "string" && e.type === ui(cinder).part("Text");
    const rename = (tree, channelId, depth, found) => put(cinder, tree, isName, element => {
        if (found) found(element.props.children);
        return row.h(Name, { key: element.key, channelId, element });
    }, depth);

    // Discord's component for the name of the other rows, drawn here because the text is inside it.
    function Item({ channelId, element: { type, props } }) {
        const tree = type(props);
        try { return rename(tree, channelId, 3) || tree; } catch (e) { row.failed(); return tree; }
    }
    // What VoiceOver reads has the name in it, for example "general, text channel, unread".
    const say = name => (label, text) => text.startsWith(name) ? label + (text === name ? "" : `, ${text.slice(name.length).trim()}`)
        : label.includes(name) ? label.replace(name, () => text) : `${text}, ${label}`;
    const labelled = (element, channelId, name) => row.h(row.Labelled, { key: element.key, id: channelId, question: [channelId, name], element, say: say(name) });

    function textChannel(tree, { channel }) {
        let name;
        const renamed = rename(tree, channel.id, 5, text => { name = text; });
        return renamed && put(cinder, renamed, p => p.accessibilityRole === "button", element => labelled(element, channel.id, name), 2) || renamed;
    }
    function channelItem(tree, { channel }) {
        const { name: element } = tree.props;
        if (!element || typeof element.type !== "function" || typeof element.props.name !== "string") return undefined;
        const item = ui(cinder).React.cloneElement(tree, { name: row.h(Item, { channelId: channel.id, element }) });
        return labelled(item, channel.id, element.props.name);
    }

    return {
        late: true,
        several: true,
        on: row.on,
        module(exports, { path }) {
            if (path === LIST) row.list(exports, "default");
            if (path !== TEXT && path !== OTHERS) return;
            const hooked = row.component(exports, "default", path === TEXT ? textChannel : channelItem);
            // Rows of the other kind work without this one.
            if (hooked) { found = true; cinder.ready(); } else if (found) cinder.report("rows-part"); else cinder.missing();
        },
    };
};

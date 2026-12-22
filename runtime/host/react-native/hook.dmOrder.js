// The order of the private chats, only as this device draws them. useMessagesData() makes what the list shows from
// Discord's own order: { channels, channelFavorites, sections: [how many favorites, how many others, ...] }. This
// changes its answer, never Discord's favorites or a setting.
//
// Discord's favorites stay first. Below them, in the same section of the list, come the plugin's (features/hook.dmOrder.js).
// Each has a title, which is a row like the others: Discord has three lists for its chats, and all of them only
// know rows of one height.
import { slots } from "./lib/slot.js";
import { ui } from "./lib/ui.js";

const LIST = "modules/main_tabs_v2/native/tabs/messages/";
const TITLE = "CINDER ";   // the id of a title's row. No chat has one like it.

export default cinder => {
    const slot = slots(cinder);
    let sections = [], redraw = () => { };
    const hooked = { data: undefined, row: undefined };

    function arrange(data, where) {
        const { channels, channelFavorites, sections: counts } = data;
        if (![channels, channelFavorites, counts].every(Array.isArray)) throw Error("another list");
        const others = new Map(channels.map(c => [c.channelId, c])), pinned = [];
        for (const { slot: title, ids, collapsed } of sections) {
            const chats = ids.map(id => others.get(id)).filter(Boolean);
            if (!chats.length) continue;   // none of them is open, or Discord has them above already
            pinned.push({ channelId: TITLE + title }, ...(collapsed ? [] : chats));
            for (const { channelId } of chats) others.delete(channelId);
        }
        if (!pinned.length) return data;
        const above = channelFavorites.concat(pinned), below = [...others.values()], now = counts.slice();
        now[where.FavoriteChannels] = above.length;
        now[where.Channels] = below.length;
        return Object.assign({}, data, { channelFavorites: above, channels: below, sections: now });
    }

    function hookData(exports) {
        const use = cinder.value(exports, "default"), where = cinder.value(exports, "MessagesDataSections");
        if (typeof use !== "function" || !where || typeof where.FavoriteChannels !== "number" || typeof where.Channels !== "number" || !ui(cinder).React) return false;
        let failed = false;
        cinder.replace(exports, "default", function () {
            const data = use.apply(this, arguments), { React } = ui(cinder);
            const [, again] = React.useState(0);
            React.useEffect(() => { redraw = () => again(n => n + 1); return () => { redraw = () => { }; }; }, []);
            return React.useMemo(() => {
                if (failed || !hooked.row || !sections.length) return data;
                try { return arrange(data, where); } catch (e) { failed = true; cinder.report("dm-order"); return data; }
            }, [data, sections]);
        });
        return true;
    }

    // MessagesItemChannelFast, ...Flash and ...Legend({ channelId, placeholderHeight }): the row of each list.
    // A list may use a row again for a title, so Discord's stays a component of its own below ours.
    function hookRows(exports) {
        const names = ["MessagesItemChannelFast", "MessagesItemChannelFlash", "MessagesItemChannelLegend"];
        if (!names.every(name => { const row = cinder.value(exports, name); return row && typeof (cinder.value(row, "type") || row) === "function"; })) return false;
        const { React, RN, h } = ui(cinder);
        for (const name of names) {
            const Row = cinder.value(exports, name);
            cinder.replace(exports, name, React.memo(props => typeof props.channelId !== "string" || !props.channelId.startsWith(TITLE) ? h(Row, props)
                : h(RN.View, { style: { height: props.placeholderHeight, justifyContent: "flex-end" } }, h(slot.Slot, { name: props.channelId.slice(TITLE.length) }))));
        }
        return true;
    }

    return {
        late: true,
        several: true,
        on: Object.assign({ sections(list) { sections = list; redraw(); } }, slot.on),
        module(exports, { path }) {
            if (path === `${LIST}useMessagesData.tsx`) hooked.data = hookData(exports);
            else if (path === `${LIST}items/MessagesItemChannel.tsx`) hooked.row = hookRows(exports);
            else return;
            if (hooked.data === false || hooked.row === false) cinder.missing(); else if (hooked.data && hooked.row) cinder.ready();
        },
    };
};

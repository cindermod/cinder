// The layout and the order in which a forum opens. ForumChannelStore has them for each forum on screen: the
// ones the user picked there, or else the server's. Only what comes from the server is replaced, and only in
// this store: Discord's channel settings read the same defaults from the channel and send them back when
// something is saved, so a value of a plugin must never get there.
import { choice } from "./lib/choices.js";

const SHARED = "../discord_common/js/shared/shared-constants/";
export default cinder => ({
    late: true,
    module(exports, { path }) {
        if (path !== "modules/forums/ForumChannelStore.tsx") return;
        const api = cinder.value(exports, "useForumChannelStoreApi"), store = typeof api === "function" ? api() : undefined;   // no hook, it only returns the store
        const state = store && typeof store.getState === "function" ? store.getState() : undefined;
        const get = cinder.value(state, "getChannelState");
        if (typeof get !== "function" || !cinder.value(state, "channelStates")) return cinder.missing();
        const constant = (file, name) => cinder.value(cinder.value(cinder.find(`${SHARED}${file}.tsx`), file), name);
        // Every later state of the store is a copy of this one, with this function in it.
        state.getChannelState = function (id) {
            const now = get.apply(this, arguments);
            if (id === null || id === undefined || store.getState().channelStates[id]) return now;
            const layoutType = constant("ForumLayout", { list: "LIST", gallery: "GRID" }[choice("forums.layout")]);
            const sortOrder = constant("ThreadSortOrder", { activity: "LATEST_ACTIVITY", created: "CREATION_DATE" }[choice("forums.order")]);
            if (layoutType === undefined && sortOrder === undefined) return now;
            return Object.assign({}, now, layoutType === undefined ? null : { layoutType }, sortOrder === undefined ? null : { sortOrder });
        };
        cinder.ready();
    },
});

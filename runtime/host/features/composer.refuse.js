// Keeps a typed message from being sent. The box keeps its text, its files and its reply.
//
// To the client:   wanted(["message"])       a plugin that is on may refuse; []: nobody does, so don't ask
// From the client: refuse(channelId, text) -> true: it must not be sent. That is final. After a second without an
//                                             answer the client sends it and counts that ("refuse-late").
import { wanted } from "./lib/wanted.js";

export default host => {
    const anyone = wanted(host, plugin => typeof plugin.refuseSend === "function" ? ["message"] : []);
    return {
        from: {
            refuse: (channelId, text) => host.cinder("refuseSend", text, channelId) === true,
        },
        connected: anyone.connected,
        disconnected: anyone.disconnected,
    };
};

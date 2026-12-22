// Which files belong to one message, when message.send is left out after a crash. Then nobody sees a message before its
// uploads, and each of them would have a question of its own. This only notes the files that Discord sends together, and
// changes nothing: Discord's function gets what it was given. In any other start it isn't there.
import { follow, together } from "../lib/filenames.js";

export default cinder => ({
    module(exports, { path }) {
        if (!cinder.isOut("message.send")) return true;
        if (path !== "actions/MessageActionCreators.tsx") return false;
        const actions = cinder.value(exports, "default"), send = cinder.value(actions, "sendMessage");
        if (typeof send === "function") actions.sendMessage = function (channelId, message, wait, options) {
            let noted;
            try {
                const files = options && options.attachmentsToUpload;
                if (Array.isArray(files) && files.length > 1 && cinder.protectors().some(g => g.names)) noted = together(files, channelId);
            } catch (e) { cinder.report("files"); }
            const sent = send.apply(this, arguments);
            if (noted) follow(noted, sent);
            return sent;
        };
        return true;
    },
    failed() { },   // then each upload is asked about
});

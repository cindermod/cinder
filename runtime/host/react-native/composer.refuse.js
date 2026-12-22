// Messages a plugin refuses stay in the box (lib/composer.js). See features/composer.refuse.js.
import { beforeSend, placeSend } from "./lib/composer.js";

export default cinder => {
    let wanted = false;
    beforeSend("refuse", () => wanted, async ({ text, params }) => {
        const refused = await cinder.ask(1000, "refuse", params.channel.id, text);
        if (refused === undefined) cinder.report("refuse-late");
        if (refused === true) cinder.report("refused");
        return refused;
    });
    return {
        late: true,   // with the first chat that opens
        module(exports, { path }) { if (placeSend(cinder, exports, path)) cinder.ready(); },
        on: { wanted(list) { wanted = list.length > 0; } },
    };
};

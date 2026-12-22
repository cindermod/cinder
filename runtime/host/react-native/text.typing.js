// The line above the message box that says who is typing (lib/typing.js).
import { lists } from "./lib/lists.js";
import { PATH, typing } from "./lib/typing.js";

export default cinder => {
    const row = lists(cinder);
    return {
        late: true,   // it loads with the first chat
        on: row.on,
        module(exports, { path }) {
            if (path !== PATH) return;
            if (typing(cinder, exports, path, "text", row)) cinder.ready(); else cinder.missing();
        },
    };
};

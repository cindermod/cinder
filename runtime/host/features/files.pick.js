// openFile(id, title), then __cinder.fileDone(id, name, error, bytes) once. For a system half: Discord's own
// picker belongs to its message box.
//   to it:    open(id, title)
//   from it:  done(id, name, error, base64)    name "": nothing was chosen. error "": all is well.
import { fromBase64 } from "./lib/bytes.js";

export default host => {
    const open = new Set();
    const done = (id, name, error, body) => { if (open.delete(id)) host.cinder("fileDone", id, name, error, fromBase64(body)); };
    return {
        onlySystem: true,
        native: {
            openFile(id, title) {
                id = String(id);
                open.add(id);
                // Otherwise the plugin would wait for ever.
                if (host.send("open", id, String(title)) === false) setTimeout(() => done(id, "", "no file can be chosen here", ""), 0);
            },
        },
        from: { done },
    };
};

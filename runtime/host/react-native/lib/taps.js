// What a tap in a chat does. Each chat makes one MessagesHandlers, whose functions belong to that object, so
// they are replaced when it is made.
//   const look = taps(cinder, handlers => { handlers.handleTapLink = ...; });
//   look(exports, info)   for module(): true once it is hooked, false when it isn't as expected
// If the callback returns false, this Discord doesn't have what it needs, and nothing was changed.
const PATH = "modules/messages/native/MessagesHandlers.tsx";
const changes = [];
let hooked;

export function taps(cinder, change) {
    changes.push({ cinder, change });
    return (exports, { path }) => {
        if (path === PATH && hooked === undefined) hooked = hook(cinder, exports);
        return hooked;
    };
}

function hook(cinder, exports) {
    const Original = cinder.value(exports, "MessagesHandlers");
    if (typeof Original !== "function" || !Original.prototype || !cinder.own(Original.prototype, "replaceCorrectMessageParams")) return false;
    function MessagesHandlers() {
        const handlers = Reflect.construct(Original, arguments, new.target || Original);
        for (const c of changes) try { if (c.change(handlers) === false) c.cinder.missing(); } catch (e) { c.cinder.report("taps"); }
        return handlers;
    }
    MessagesHandlers.prototype = Original.prototype;
    cinder.replace(exports, "MessagesHandlers", MessagesHandlers);
    return true;
}

// The GIF picker above the keyboard of a chat.
//   gifs.startPage   the page it opens on. Going back shows Discord's start page, and a search keeps its results.
//   gifs.tap         a tap puts the link into the message box instead of sending it
// Other pickers (profile, gifts) stay as they are.
import { choice } from "./lib/choices.js";
import { box, placeBox, textIn } from "./lib/composer.js";
import { ui } from "./lib/ui.js";

const PICKER = "modules/gif_picker/native/GIFPicker.tsx", START = "modules/gif_picker/native/GIFPickerCategoriesPage.tsx", TABS = "modules/expression_picker/native/ExpressionPicker.tsx";

// True when the link is in the box.
function insert(url, channelId) {
    const b = box(), input = b && b.ref.current;
    if (!url || typeof url !== "string" || !input || b.channelId !== channelId) return false;
    const before = textIn(b);
    input.insertText(before && !/\s$/.test(before) ? ` ${url} ` : `${url} `);
    if (typeof input.openSystemKeyboard === "function") input.openSystemKeyboard();
    return true;
}

export default cinder => {
    const hooked = new Set();
    let Opened;   // React context: what one open picker shares with its start page
    const replaced = (exports, make) => {
        const Original = cinder.value(exports, "default");
        if (!Original) { cinder.missing(); return false; }
        const Mine = make(Original);
        cinder.replace(exports, "default", Mine);
        return true;
    };
    const make = {
        [TABS]: Original => function ExpressionPicker(props) {
            const { h } = ui(cinder), { inPortalKeyboard, channel, onPressGIF } = props;
            if (!inPortalKeyboard || !channel || typeof onPressGIF !== "function") return h(Original, props);
            return h(Original, Object.assign({}, props, {
                onPressGIF(gif) {
                    let done = false;
                    try { done = choice("gifs.tap") === "insert" && insert(gif && gif.url, channel.id); } catch (e) { cinder.report("gif"); }
                    if (!done) onPressGIF.apply(this, arguments);
                },
            }));
        },
        [PICKER]: Original => function GIFPicker(props) {
            const { React, h } = ui(cinder);
            Opened = Opened || React.createContext(null);
            const { bottomSheetRef, initialQuery } = props;
            const open = React.useMemo(() => ({ first: choice("gifs.startPage") === "favorites" && !(initialQuery && initialQuery.trim()), busy: false }), []);
            // Choosing a category also pulls the picker up to full height. Not for this one: nobody tapped.
            const sheet = React.useMemo(() => ({ get current() { return open.busy || !bottomSheetRef ? undefined : bottomSheetRef.current; } }), [bottomSheetRef]);
            return h(Opened.Provider, { value: open }, h(Original, Object.assign({}, props, { bottomSheetRef: sheet })));
        },
        [START]: Original => function GIFPickerCategoriesPage(props) {
            const { React, h } = ui(cinder);
            Opened = Opened || React.createContext(null);
            const open = React.useContext(Opened);
            React.useLayoutEffect(() => {
                const { favoritesCategory: favorites, onSelectCategory } = props;
                if (!open || !open.first) return;
                open.first = false;
                if (!favorites) return;   // none yet: Discord's start page
                open.busy = true;
                try { onSelectCategory(favorites.type, favorites.name); } catch (e) { cinder.report("gif"); } finally { open.busy = false; }
            }, []);
            return h(Original, props);
        },
    };
    return {
        late: true,   // when the picker is first opened
        module(exports, { path }) {
            placeBox(cinder, exports, path);
            if (!make[path] || hooked.has(path) || !replaced(exports, make[path])) return;
            hooked.add(path);
            if (hooked.size === 3) cinder.ready();
        },
    };
};

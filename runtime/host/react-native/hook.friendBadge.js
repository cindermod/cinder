// How many requests are waiting. Message requests: the number and the dot on the MessageRequestsButton above the
// private chats. Friend requests have no badge on phones; FriendsScreen says "3 incoming, 1 outgoing" in the row that
// leads to them. The button and the row stay, only what counts goes.
import { choice } from "./lib/choices.js";
import { lists, put } from "./lib/lists.js";
import { ui } from "./lib/ui.js";

const BUTTON = "modules/main_tabs_v2/native/shared_components/MessageRequestsButton.tsx";
const FRIENDS = "modules/main_tabs_v2/native/friends/screens/FriendsScreen.tsx";
const PLAIN = "design/components/Button/native/IconButton.native.tsx";   // what Discord uses when the count is 0

export default cinder => {
    const { component } = lists(cinder);
    let found = false;
    const hidden = name => () => choice(name) === "hidden";
    const without = (element, name) => ui(cinder).React.cloneElement(element, { [name]: undefined });

    // One of two: a button with { buttonText: "3", badge: true }, or a box with a Button({ text: "3" }) and a dot.
    function requests(tree) {
        const { React, h } = ui(cinder), { props } = tree;
        if (typeof props.buttonText === "string") return React.cloneElement(tree, { buttonText: undefined, badge: false });
        const [button, dot] = Array.isArray(props.children) ? props.children : [];
        if (!button || !button.props || !dot) return undefined;
        const IconButton = cinder.value(cinder.find(PLAIN), "IconButton"), { text, ...rest } = button.props;
        return React.cloneElement(tree, { children: [typeof text === "string" && IconButton ? h(IconButton, rest) : button, false] });
    }
    // The row is one of the actions above the list, or, without any friends, in what the list shows instead.
    const friends = tree => put(cinder, tree, p => Array.isArray(p.actions) && "defaultNoResultsFound" in p, list => {
        const { actions, defaultNoResultsFound: empty } = list.props;
        return ui(cinder).React.cloneElement(list, {
            actions: actions.map(a => a && typeof a.subLabel === "string" ? Object.assign({}, a, { subLabel: undefined }) : a),
            defaultNoResultsFound: put(cinder, empty, p => typeof p.subLabel === "string", row => without(row, "subLabel")) || empty,
        });
    });

    return {
        late: true,
        several: true,
        module(exports, { path }) {
            const hooked = path === BUTTON ? component(exports, "default", requests, hidden("requests.messageCount"))
                : path === FRIENDS ? component(exports, "default", friends, hidden("requests.friendCount")) : undefined;
            if (hooked) { found = true; cinder.ready(); } else if (hooked === false) if (found) cinder.report("request-count"); else cinder.missing();
        },
    };
};

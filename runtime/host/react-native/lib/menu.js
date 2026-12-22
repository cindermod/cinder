// The entries of plugins in Discord's own menus, drawn with Discord's own rows. The runtime's half is
// features/lib/menu.js. Entries are asked for once, when the menu opens, and again after a switch in it.
import { iconOf } from "./picture.js";
import { ui } from "./ui.js";

const ask = (cinder, target) => {
    const menu = cinder.call("entries", target);
    return menu && Array.isArray(menu.entries) ? menu : { n: 0, entries: [] };   // hide: see hiding()
};

// The menus on screen. on, for every feature with a menu: a plugin has more to show in it (requestRedraw).
const shown = new Set();
export const on = { again() { for (const f of [...shown]) f(); } };

// The flat list as a tree: a submenu is { id, text, items }.
function nest(entries) {
    const top = [];
    for (const entry of entries) {
        let list = top;
        for (const step of entry.path || []) {
            let sub = list.find(e => e.items && e.id === step.id && e.plugin === entry.plugin);
            if (!sub) list.push(sub = { plugin: entry.plugin, id: step.id, text: step.label, icon: step.icon, disabled: step.disabled, items: [] });
            list = sub.items;
        }
        list.push(entry);
    }
    return top;
}
const under = (list, path) => path.reduce((items, { plugin, id }) => (items.find(e => e.items && e.id === id && e.plugin === plugin) || { items: [] }).items, list);

// The state of an open menu: what is in it, and what a tap does. close() closes the menus around it.
// once: the menu was made when it opened and can't be asked again, so every tap closes it.
function useMenu(cinder, target, close, { path = [], first, once } = {}) {
    const { part, React, open, close: closeSheet, openProfile } = ui(cinder);
    const [menu, setMenu] = React.useState(first || (() => ask(cinder, target)));
    React.useEffect(() => {
        if (once) return undefined;
        const again = () => setMenu(ask(cinder, target));
        shown.add(again);
        return () => { shown.delete(again); };
    }, []);
    const args = e => ["act", menu.n, target, e.plugin, e.id];
    return {
        menu, items: under(nest(menu.entries), path),
        tap(e) {
            if (e.items) {
                const key = `CINDER-MENU-${path.length}`, inside = path.concat(e);
                return open(key, SubMenu, { cinder, target, path: inside, first: menu, once, close: () => { closeSheet(key); close(); } });
            }
            // A switch or a choice stays open and shows what became of it, so it waits for the plugin.
            if (e.type && !once) { cinder.call(...args(e)); setMenu(ask(cinder, target)); return; }
            close();
            const action = e.phoenixAction;
            if (action && action.type === "openUserProfile" && part("showUserProfile")) openProfile(action);
            else cinder.post(...args(e));
        },
    };
}

function rows(cinder, { items, tap }, icons) {
    const { h, part, Boundary } = ui(cinder);
    const Row = part("Row"), SwitchRow = part("SwitchRow");
    const picture = (name, svg) => { const IconComponent = iconOf(cinder, { name, svg }); return IconComponent && h(Row.Icon, { IconComponent }); };
    return h(Row.Group, { hasIcons: icons }, items.map((e, i) => {
        const props = { label: String(e.text || e.label), icon: icons ? picture(e.icon, e.svg) : undefined, disabled: !!e.disabled, variant: e.danger ? "danger" : "default" };
        const row = e.type === "check" && SwitchRow ? h(SwitchRow, Object.assign(props, { value: !!e.checked, onValueChange: () => tap(e) }))
            : h(Row, Object.assign(props, {
                arrow: e.items ? true : undefined,
                trailing: e.checked ? picture("CheckmarkLarge") : undefined,
                onPress: e.plain && !e.items ? undefined : () => tap(e),
            }));
        return h(Boundary, { key: `${e.plugin}/${e.id}/${i}` }, row);
    }));
}

function SubMenu({ cinder, target, path, first, once, close }) {
    const { h, part, Boundary } = ui(cinder);
    const menu = useMenu(cinder, target, close, { path, first, once });
    return h(part("ActionSheet"), null,
        path.length ? h(Boundary, { key: "title" }, h(part("Title"), { title: path[path.length - 1].text })) : null,
        h(Boundary, { key: "rows" }, rows(cinder, menu, true)));
}

// A menu of its own, over what is open. False when there is nothing in it.
export function openMenu(cinder, target) {
    const { open, close } = ui(cinder), key = "CINDER-MENU";
    const first = ask(cinder, target);
    if (!first.entries.length) return false;
    open(key, SubMenu, { cinder, target, path: [], first, once: true, close: () => close(key) });
    return true;
}

// A group of rows for a sheet of Discord's.
function Rows({ cinder, target, close, icons }) {
    const menu = useMenu(cinder, target, close);
    return menu.items.length ? rows(cinder, menu, icons) : null;
}
export function group(cinder, target, { icons = true, close = () => ui(cinder).close() } = {}) {
    const { h, Boundary } = ui(cinder);
    return h(Boundary, { key: "CINDER" }, h(Rows, { cinder, target, close, icons }));
}

// A sheet of Discord's from which plugins may also hide rows. rows: { id: keys of Discord's translations }, for
// every row the sheet can have. A row is known by its label, as Discord's own code knows which one was tapped.
// Only what is certain is hidden: a label that a second row has, here or in Discord's table, says nothing. If
// nothing to tap would be left, or a translation fails, all of it stays.
function Sheet({ cinder, target, sheet, rows: known, close }) {
    const { React, h, Boundary } = ui(cinder);
    const menu = useMenu(cinder, target, close);
    const own = menu.items.length ? h(Boundary, { key: "CINDER" }, rows(cinder, menu, true)) : null;
    const less = menu.menu.hide ? without(cinder, sheet, menu.menu.hide, known) : sheet;
    return own ? between(cinder, less, own) : less;
}
export function hiding(cinder, target, sheet, known) {
    const { h, Boundary, close } = ui(cinder);
    return h(Boundary, { key: sheet.key === null ? undefined : sheet.key, instead: sheet }, h(Sheet, { cinder, target, sheet, rows: known, close: () => close() }));
}
function without(cinder, sheet, hide, known) {
    const { React } = ui(cinder), intl = cinder.find("intl/index.native.tsx");
    const texts = cinder.value(intl, "intl"), names = cinder.value(intl, "t");
    const owner = new Map();   // label -> the id of its row, or null when several have it
    try {
        for (const id of Object.keys(known)) for (const key of known[id]) {
            const text = texts.string(names[key]);
            if (typeof text === "string" && text) owner.set(text, owner.has(text) && owner.get(text) !== id ? null : id);
        }
    } catch (e) { cinder.report("label"); return sheet; }
    const seen = new Map();   // label -> how many have it, however deep
    (function count(node) {
        if (Array.isArray(node)) return node.forEach(count);
        if (!node || !node.props) return;
        const { label, children } = node.props;
        if (typeof label === "string") seen.set(label, (seen.get(label) || 0) + 1);
        count(children);
    })(sheet.props.children);
    const goes = row => !!row.props && hide.includes(owner.get(row.props.label)) && seen.get(row.props.label) === 1;
    const groups = groupsOf(sheet).map(group => {
        if (!group.props) return group;
        const all = [].concat(group.props.children).filter(Boolean), left = all.filter(row => !goes(row));
        return left.length === all.length ? group : left.length ? React.cloneElement(group, { children: left }) : null;
    }).filter(Boolean);
    return groups.some(taps) ? React.cloneElement(sheet, { children: groups }) : sheet;
}
// Whether there is something to tap in it. A hint of Discord's alone is no menu.
const taps = node => Array.isArray(node) ? node.some(taps)
    : !!node && !!node.props && (["onPress", "onValueChange"].some(f => typeof node.props[f] === "function") || taps(node.props.children));

function groupsOf(sheet) {
    let groups = sheet.props.children;
    while (Array.isArray(groups) && groups.length === 1 && Array.isArray(groups[0])) groups = groups[0];
    return [].concat(groups).filter(g => g !== undefined && g !== null && g !== false);
}

// The rows between a sheet's groups: above the last one, where Discord keeps what deletes or reports.
export function between(cinder, sheet, element) {
    const groups = groupsOf(sheet);
    const at = groups.length > 1 ? groups.length - 1 : groups.length;
    return ui(cinder).React.cloneElement(sheet, { children: groups.slice(0, at).concat([element], groups.slice(at)) });
}

// The same in a popup menu (Discord's ContextMenu): a section above the last. Those have no icons here,
// and close by themselves.
function Popup({ cinder, target, menu }) {
    const { h, icon } = ui(cinder);
    const { items, tap } = useMenu(cinder, target, () => { });
    const own = items.map(e => ({
        label: String(e.text || e.label), disabled: !!(e.disabled || e.plain), variant: e.danger ? "destructive" : undefined,
        IconComponent: e.checked ? icon("CheckmarkLarge") : undefined, action: () => tap(e),
    }));
    const sections = menu.props.items;
    return h(menu.type, Object.assign({}, menu.props, own.length ? { items: sections.slice(0, -1).concat([own], sections.slice(-1)) } : null));
}
export function popup(cinder, target, menu) {
    // Without it, Discord's menu as it was.
    if (!Array.isArray(menu.props.items) || !menu.props.items.every(Array.isArray)) return undefined;
    return ui(cinder).h(Popup, { cinder, target, menu, key: menu.key === null ? undefined : menu.key });
}

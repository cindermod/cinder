/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Cinder: Vencord's PinDMs. The pins, their categories and the context menu items are Vencord's;
// the DM list is Phoenix's own, ordered natively (native.cpp): pinned DMs sit above the others in
// the order sent from here, category by category as Vencord shows them (within a category by last
// message, or in the custom order). Phoenix's list has no sections: a category's header is drawn
// above its first DM, in that DM row's slot "dm-top:<channel>" (ui/dm_row.cpp; not drawn for now:
// Phoenix's list can't be made to leave room for it yet, see kListRoom there). Clicking a header
// collapses it (the chevron turns) but still shows its DMs; right-clicking it opens Vencord's
// category menu. A category with no DMs has no row to draw its header above. While no header is drawn, "Pin DMs" in a DM's
// menu opens a window with the categories and that menu's items (components/CategoriesModal.tsx).

import { definePluginSettings } from "@api/Settings";
import { Paragraph } from "@components/Paragraph";
import { Devs } from "@utils/constants";
import { requestRedraw } from "@utils/misc";
import definePlugin, { OptionType } from "@utils/types";
import { onAccountsChange } from "cinder/accounts";
import { accountCertain, accountGeneration, onLoginLost } from "cinder/stores";
import { addSlotProvider, removeSlotProvider } from "cinder/ui";
import { ChannelStore, closeModal, ContextMenuApi, FluxDispatcher, Menu, openModal } from "@webpack/common";

import { contextMenus } from "./components/contextMenu";
import { openCategoryModal } from "./components/CreateCategoryModal";
import { canMoveCategory, canMoveCategoryInDirection, categoriesCurrent, Category, collapseCategory, currentUserCategories, init as initData, moveCategory, removeCategory } from "./data";

// Absent on phones, whose host takes the pins from dmSections below.
const Native = VencordNative.pluginHelpers.PinDMs as {
    setPins?(pins: { ids: string[]; custom: boolean; }): void;
};

// Whether the categories' headers are drawn, and with them Vencord's menu to edit, move and delete a category: on phones,
// where menus have submenus as well. Not on a PC (ui/dm_row.cpp, kListRoom).
export const headersDrawn = !Native.setPins;

// Newest message first. The stores see a message before the plugins' flux handlers do, and leave
// ephemeral ones out, as Discord does. Each channel's key is made once, not per comparison.
export const PrivateChannelSortStore = {
    getPrivateChannelIds: () => ChannelStore.getSortedPrivateChannels()
        .map((c: any): [bigint, string] => [BigInt(c.last_message_id ?? c.id), c.id])
        .sort((a, b) => (a[0] === b[0] ? 0 : b[0] > a[0] ? 1 : -1))
        .map(([, id]) => id),
};

export const enum PinOrder {
    LastMessage,
    Custom
}

export const settings = definePluginSettings({
    headings: {
        type: OptionType.COMPONENT,
        description: "",
        hidden: () => headersDrawn,
        component: () => Paragraph({ children: "The names of your categories aren't shown in the DM list yet. To edit, move or delete a category, right-click any DM and choose Pin DMs." })
    },
    pinOrder: {
        type: OptionType.SELECT,
        description: "Which order should pinned DMs be displayed in?",
        options: [
            { label: "Most recent message", value: PinOrder.LastMessage, default: true },
            { label: "Custom (right click channels to reorder)", value: PinOrder.Custom }
        ],
        onChange: () => syncPins()
    },
    canCollapseDmSection: {
        type: OptionType.BOOLEAN,
        displayName: "Can Collapse DM Section",
        description: "Allow uncategorised DMs section to be collapsable",
        unavailable: headersDrawn ? "Not on Cinder yet: only your own categories can be folded." : "Not on Cinder yet: DMs can't be folded in Discord's list.",
        default: false
    },
    userBasedCategoryList: {
        type: OptionType.CUSTOM,
        default: {} as Record<string, Category[]>
    }
});

// Each category's DMs in the order Phoenix's list should show them (collapsed categories too: the
// list does not hide them yet), and the first of them that is an open DM: its row gets the header.
// Closed DMs go to the native side too (after the open ones of their category, by last message),
// so a DM is pinned again as soon as it is reopened.
type Section = { category: Category; ids: string[]; first?: string; };
function sections(): Section[] {
    const open = PrivateChannelSortStore.getPrivateChannelIds();
    const byMessage = settings.store.pinOrder === PinOrder.LastMessage;
    const known = new Set(open);
    return currentUserCategories.map(category => {
        const mine = new Set(category.channels);
        const ids = byMessage
            ? [...open.filter(id => mine.has(id)), ...category.channels.filter(id => !known.has(id))]
            : [...category.channels];
        return { category, ids, first: ids.find(id => known.has(id)) };
    });
}

let owner = -1;
let active = false;
let unlisten: (() => void) | undefined;

// IDs can repeat across accounts. Bind each action to the account that
// drew it, including an action already queued when the window closes.
let revision = 0;
let editor: { key?: string; } | undefined;
const accountReady = () => active && owner === accountGeneration() && accountCertain();
let refreshQueued = false;
export function pinsReady() {
    if (!accountReady()) return false;
    if (categoriesCurrent()) return true;
    // Import replaces the settings object. A menu or editor from before it holds
    // a saving proxy for the entire old list, including other accounts.
    // Wait until after the current render before retiring the old views.
    if (!refreshQueued) {
        refreshQueued = true;
        queueMicrotask(() => {
            refreshQueued = false;
            if (accountReady() && !categoriesCurrent()) void init();
        });
    }
    return false;
}
export function pinAction(fn: () => void) {
    const started = revision, ready = pinsReady();
    return () => { if (ready && started === revision && pinsReady()) fn(); };
}
export function editorAction(fn: () => void) {
    const current = editor;
    return pinAction(() => { if (current && editor === current) fn(); });
}
function closeEditor() {
    const old = editor;
    editor = undefined;
    if (old?.key) closeModal(old.key);
}
function invalidateViews() {
    ++revision;
    closeEditor();
    // Discard the click IDs even if the new account uses the same DM slot.
    removeSlotProvider(headers);
    if (active) addSlotProvider(headers);
}
export function openPinModal(render: Parameters<typeof openModal>[0]) {
    if (!pinsReady()) return;
    closeEditor();
    const current: { key?: string; } = {};
    editor = current;
    current.key = openModal(props => {
        if (editor !== current || !pinsReady()) return null;
        return render({ ...props, onClose: () => {
            if (editor !== current) return;
            editor = undefined;
            props.onClose();
        } });
    }, { onCloseCallback: () => { if (editor === current) editor = undefined; } });
    return current.key;
}

// Keep a single line in the existing row. Never insert a new row or change its height.
// What was last sent to the native side: the headers follow it, so they sit where the pins are.
let sent = "";
let shown: Section[] = [];
let sentHeaders = "";
// Always the custom order: this order is the categories', and by last message within each one.
// force: send (and re-sort) even when the order is the same.
export function syncPins(force = true) {
    if (!active) return;
    const secs = pinsReady() ? sections() : [];
    shown = secs;
    if (!Native.setPins) requestRedraw();   // a phone also shows whether a category is collapsed
    const ids = secs.flatMap(s => s.ids);
    const key = ids.join(",");
    if (force || key !== sent) {
        sent = key;
        Native.setPins?.({ ids, custom: true });
        resort();
    }
    (globalThis as any).__cinder?.uiSchedule?.(true);   // the headers at once, not on the next pass
    // The list makes room for a header when it rebuilds its rows: once more after the slots are in
    // (uiSchedule sends them in 16 ms), when the rows that have one changed.
    const headerKey = secs.map(s => s.first ?? "").join(",");
    if (headerKey !== sentHeaders) {
        sentHeaders = headerKey;
        setTimeout(() => { if (sentHeaders === headerKey) resort(); }, 100);
    }
}

function resort() {
    if (!Native.setPins) return;   // a phone's host asks for dmSections instead
    // Phoenix re-sorts its DM list only while handling an event; a call ending in a channel that
    // does not exist is one that changes nothing else.
    FluxDispatcher.dispatch({ type: "CALL_DELETE", d: { channel_id: "1" } });
}

async function init() {
    const generation = accountGeneration();
    if (owner !== generation || !categoriesCurrent()) invalidateViews();
    await initData();
    if (!active || generation !== accountGeneration()) return;
    owner = generation;
    syncPins();
}

const chevron = (open: boolean) => (
    <svg width="16" height="16" fill="none" viewBox="0 0 24 24">
        <path fill="currentColor" d={open
            ? "M5.3 9.3a1 1 0 0 1 1.4 0l5.3 5.29 5.3-5.3a1 1 0 1 1 1.4 1.42l-6 6a1 1 0 0 1-1.4 0l-6-6a1 1 0 0 1 0-1.42Z"
            : "M9.3 5.3a1 1 0 0 0 0 1.4l5.29 5.3-5.3 5.3a1 1 0 1 0 1.42 1.4l6-6a1 1 0 0 0 0-1.4l-6-6a1 1 0 0 0-1.42 0Z"} />
    </svg>
);

// After a change to the categories: re-sent only when the order changed (a collapse does not).
function then(fn: () => void) {
    return pinAction(() => { fn(); syncPins(false); });
}

// Phoenix's DM list declares its rows' heights instead of measuring them: the native side adds a
// slot's height to its row only when the slot's height is fixed (ui/dm_row.cpp).
const HEADER_HEIGHT = 36;

// Vencord's renderCategory: the name in the category's colour, a chevron, and its menu.
function CategoryHeader({ category }: { category: Category; }) {
    if (!pinsReady() || !currentUserCategories.includes(category)) return null;
    const started = revision;
    return (
        <div
            style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%", height: HEADER_HEIGHT, padding: "0 8px 0 16px" }}
            onClick={then(() => collapseCategory(category.id, !category.collapsed))}
            onContextMenu={(e: any) => started === revision && pinsReady() && ContextMenuApi.openContextMenu(e, () => started === revision && pinsReady() && (
                <Menu.Menu navId="vc-pindms-header-menu" onClose={() => { }} color="danger" aria-label="Pin DMs Category Menu">
                    <Menu.MenuItem id="vc-pindms-edit-category" label="Edit Category" freshNavAction action={pinAction(() => openCategoryModal(category.id, null))} />
                    {canMoveCategory(category.id) && (
                        <>
                            {canMoveCategoryInDirection(category.id, -1) && <Menu.MenuItem id="vc-pindms-move-category-up" label="Move Up" freshNavAction action={then(() => moveCategory(category.id, -1))} />}
                            {canMoveCategoryInDirection(category.id, 1) && <Menu.MenuItem id="vc-pindms-move-category-down" label="Move Down" freshNavAction action={then(() => moveCategory(category.id, 1))} />}
                        </>
                    )}
                    <Menu.MenuSeparator />
                    <Menu.MenuItem id="vc-pindms-delete-category" color="danger" label="Delete Category" freshNavAction action={then(() => removeCategory(category.id))} />
                </Menu.Menu>
            ))}
        >
            <span style={{ color: `#${category.color.toString(16).padStart(6, "0")}`, fontSize: 14, fontWeight: 500 }}>{category.name ?? "uh oh"}</span>
            {chevron(!category.collapsed)}
        </div>
    );
}

// The slots: a header above each category's first open DM, as last sent to the native side.
function headers() {
    const out = new Map<string, () => any>();
    if (!pinsReady()) return out;
    for (const { category, first } of shown) {
        if (first && currentUserCategories.includes(category)) out.set(`dm-top:${first}`, () => <CategoryHeader category={category} />);
    }
    return out;
}

const inCategory = (id?: string) => !!id && currentUserCategories.some(c => c.channels.includes(id));

export default definePlugin({
    name: "PinDMs",
    description: "Allows you to pin private channels to the top of your DM list. To pin/unpin or re-order pins, right click DMs",
    tags: ["Friends", "Organisation"],
    authors: [Devs.Ven, Devs.Aria],
    privacy: [],
    security: [],
    requires: ["hook.dmOrder"],
    settings,
    contextMenus,

    // For phones (runtime/host/features/hook.dmOrder.js): what is above the other chats, in this order. Each
    // section's header is in the slot, and a collapsed one shows nothing else.
    dmSections: () => (pinsReady() ? shown : []).filter(s => s.first).map(({ category, ids, first }) => ({ slot: `dm-top:${first}`, ids, collapsed: !!category.collapsed })),

    start() {
        active = true;
        const refresh = () => {
            if (!active) return;
            if (!pinsReady()) invalidateViews();
            syncPins(false);
        };
        const accounts = onAccountsChange(refresh);
        const login = onLoginLost(refresh);
        unlisten = () => { accounts(); login(); };
        addSlotProvider(headers);
        return init();
    },
    stop() {
        active = false;
        invalidateViews();
        unlisten?.();
        unlisten = undefined;
        owner = -1;
        sent = "";
        sentHeaders = "";
        shown = [];
        Native.setPins?.({ ids: [], custom: false });
        resort();
    },
    flux: {
        CONNECTION_OPEN: init,
        RESUMED() {
            if (!pinsReady()) invalidateViews();
            syncPins(false);
        },
        // By last message, a new message can move a DM within its category.
        MESSAGE_CREATE({ message }: any) {
            if (settings.store.pinOrder !== PinOrder.LastMessage || ((message?.flags ?? 0) & 64)) return;   // 64: ephemeral
            if (inCategory(message?.channel_id)) syncPins(false);
        },
        // A pinned DM opened again or closed: its header may move (it may be the first open one).
        CHANNEL_CREATE(e: any) { if (inCategory((e?.channel ?? e)?.id)) syncPins(false); },
        CHANNEL_DELETE(e: any) { if (inCategory((e?.channel ?? e)?.id)) syncPins(false); },
    },
});

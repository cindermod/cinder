// What the page of one of the user's own plugins does. The question before one runs is core/user_questions.h.
import { showToast, TextInput, Toasts } from "@webpack/common";
import { CodeBlock } from "@components/CodeBlock";
import { Button } from "@components/Button";
import { ModalRoot, ModalHeader, ModalContent, ModalFooter, openModalWhenReady } from "@utils/modal";
import { NoticeColors, showNotice } from "@api/Notices";
import { renderAll } from "cinder/ui";

const C = globalThis.__cinder;
const { h } = C;
const N = globalThis.__native;

// "Remove" on a plugin's page. others: the plugins in the same file.
export const removing = (name, others) => [
    `Its files move out of your plugins folder, into the folder userplugins-removed beside it. Cinder never deletes them.`,
    ...others.length ? [`This also removes ${others.join(", ")}, from the same files.`] : [],
    "Its settings stay, in case you put it back.",
];
C.askRemove = (key, name, others) => {
    const lines = removing(name, JSON.parse(others || "[]"));
    let replied = false;
    const remove = close => {
        if (replied) return;
        replied = true;
        if (N.userPluginRemove(key)) showToast(`${name} is removed.`, Toasts.Type.SUCCESS);
        else showToast(`The files of ${name} couldn't be moved. Close the programs that have them open, then try again.`, Toasts.Type.FAILURE);
        close?.();
    };
    openModalWhenReady(props => h(ModalRoot, {},
        h(ModalHeader, {}, h("span", { style: { fontSize: 22, fontWeight: 700 } }, `Remove ${name}?`)),
        h(ModalContent, { style: { gap: 12 } }, ...lines.map(l => h("span", {}, l))),
        h(ModalFooter, {},
            h(Button, { variant: "secondary", onClick: () => remove(props.onClose) }, "Remove"),
            h(Button, { onClick: () => props.onClose() }, "Keep it"))), {
        modalKey: "cinder-user-plugin-remove",
        onUnavailable: () => showNotice({ message: `Remove ${name}? ${lines.join(" ")}`, color: NoticeColors.WARNING, buttonText: "Remove", callback: ({ dismiss }) => remove(dismiss) }),
    });
};

// "Add from a Link" (key ""), and "Check for an Update" of a plugin that came from one. The core downloads and keeps the
// file; here is the window: the address, then everything that is in it, and only then the plugins folder.
export const IP = "Cinder downloads this from the address you typed. That server sees your IP address.";
let link = null;   // { key, name, url, state: "address" | "loading" | "files", problem, files, open: Map<path, { text, more, from }> }
function download() {
    const url = link.url.trim();
    link.problem = url || link.key ? N.userPluginFetch(url, link.key) : "Type an address first.";
    link.state = link.problem ? "address" : "loading";
    renderAll();
}
C.linkDone = said => {
    if (link?.state !== "loading") return;
    const { problem, files, name, same } = JSON.parse(said);
    Object.assign(link, { problem, files, same, file: name, state: problem ? "address" : "files" });
    renderAll();
};
function showLines(path, from) {
    const { text, more } = JSON.parse(N.userPluginText(path, from) || "{}");
    link.open.set(path, { text: text ?? "", more: !!more, from });
    renderAll();
}
function LinkedFile({ f }) {
    const open = link.open.get(f.path);
    const lines = f.lines === 1 ? "1 line" : `${f.lines} lines`;
    return h("div", { style: { display: "flex", flexDirection: "column", gap: 6 } },
        h("div", { style: { display: "flex", gap: 8, alignItems: "center" } },
            h(Button, { size: "small", variant: "secondary", onClick: () => { if (open) { link.open.delete(f.path); renderAll(); } else showLines(f.path, 0); } }, open ? "Hide" : "Show"),
            h("span", {}, `${f.shown} (${lines})`)),
        open && h(CodeBlock, { content: open.text }),
        open && (open.from > 0 || open.more) && h("div", { style: { display: "flex", gap: 8 } },
            open.from > 0 && h(Button, { size: "small", variant: "secondary", onClick: () => showLines(f.path, open.from - 200) }, "Lines before"),
            open.more && h(Button, { size: "small", variant: "secondary", onClick: () => showLines(f.path, open.from + 200) }, "More lines")));
}
function LinkWindow({ close }) {
    if (!link) return null;
    const { key, name, state, problem, files, same, file } = link;
    const title = key ? `Update ${name}?` : state === "files" ? `Add ${file}?` : "Add a plugin from a link";
    const cancel = h(Button, { variant: "secondary", onClick: close }, state === "files" && same ? "Close" : "Cancel");
    const body = state === "loading" ? [h("span", {}, "Downloading...")] :
        state === "files" ? (same ? [h("span", {}, `${name} is up to date.`)] : [
            h("span", {}, "This is everything in it that can run. Nothing of it has run yet, and Cinder asks you again before it does."),
            ...files.map(f => h(LinkedFile, { f })),
        ]) : [
            !key && h("span", {}, "The address of a .tsx, .ts, .jsx, .js or .zip file. It has to start with https://."),
            !key && h(TextInput, { id: "cinder-plugin-link", value: link.url, placeholder: "https://example.com/myPlugin.tsx", onChange: v => { link.url = v; } }),
            problem && h("span", { style: { color: "var(--text-danger, #f23f43)" } }, problem),
            h("span", {}, IP),
        ];
    return h(ModalRoot, {},
        h(ModalHeader, {}, h("span", { style: { fontSize: 22, fontWeight: 700 } }, title)),
        h(ModalContent, { style: { gap: 12 } }, ...body),
        h(ModalFooter, {},
            state === "address" && h(Button, { onClick: download }, key ? "Try again" : "Download"),
            state === "files" && !same && h(Button, { onClick() { if (link?.state === "files") { link.state = "done"; N.userPluginTake(); } close(); } }, "Put it into my plugins folder"),
            cancel));
}
C.askLink = (key, name) => {
    if (link) return;
    link = { key, name, url: "", state: "address", problem: "", files: [], open: new Map() };
    openModalWhenReady(props => h(LinkWindow, { close: () => props.onClose() }), {
        modalKey: "cinder-plugin-link",
        onCloseCallback() { link = null; N.userPluginFetch("", ""); },
        onUnavailable() { link = null; showToast("This Discord can't show the window for it. Download the file, then use Add Plugin.", Toasts.Type.FAILURE); },
    });
    if (key && link) download();
};

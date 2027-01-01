// What the page of one of the user's own plugins does. The question before one runs is core/user_questions.h.
import { showToast, TextInput, Toasts } from "@webpack/common";
import { CodeBlock } from "@components/CodeBlock";
import { Button } from "@components/Button";
import { ModalRoot, ModalHeader, ModalContent, ModalFooter, hasModalOpen, isModalWaiting, openModalWhenReady } from "@utils/modal";
import { renderAll } from "cinder/ui";

const C = globalThis.__cinder;
const { h } = C;
const N = globalThis.__native;

// "Add from a Link" (key ""), and "Check for an Update" of a plugin that came from one. The core downloads and keeps the
// file; here is the window: the address, then everything that is in it, and only then the plugins folder.
export const IP = "Cinder downloads this from the address you typed. That server sees your IP address.";
let link = null;   // { key, name, url, revision, state: "address" | "waiting" | "loading" | "files", problem, files, open: Map<path, { text, more, from }> }

// A file opening, a new page or a download finishing can put another button
// in the same position. Retire the old clicks only when the preview changes.
function redrawLink() {
    link.revision++;
    renderAll();
}
function linkButton({ onClick, ...props }, label) {
    const active = link, revision = active.revision;
    return h(Button, { ...props, "data-click-revision": revision, onClick: () => {
        if (link === active && active.revision === revision && active.state !== "done") onClick();
    } }, label);
}
function download() {
    const firstCheck = link?.state === "waiting";
    if (!firstCheck && link?.state !== "address") return;
    const url = link.url.trim();
    link.problem = url || link.key ? N.userPluginFetch(url, link.key) : "Type an address first.";
    link.state = link.problem ? "address" : "loading";
    // The first frame already has the progress text and Cancel. Keep that click valid.
    if (!firstCheck || link.problem) redrawLink();
}
C.linkDone = said => {
    if (link?.state !== "loading") return;
    const { problem, files, name, same } = JSON.parse(said);
    Object.assign(link, { problem, files, same, file: name, state: problem ? "address" : "files" });
    redrawLink();
};
function showLines(path, from) {
    const { text, more } = JSON.parse(N.userPluginText(path, from) || "{}");
    link.open.set(path, { text: text ?? "", more: !!more, from });
    redrawLink();
}
function LinkedFile({ f }) {
    const open = link.open.get(f.path);
    const lines = f.lines === 1 ? "1 display row" : `${f.lines} display rows`;
    return h("div", { style: { display: "flex", flexDirection: "column", gap: 6 } },
        h("div", { style: { display: "flex", gap: 8, alignItems: "center" } },
            linkButton({ size: "small", variant: "secondary", onClick: () => {
                if (open) { link.open.delete(f.path); redrawLink(); }
                else showLines(f.path, 0);
            } }, open ? "Hide" : "Show"),
            h("span", {}, `${f.shown} (${lines})`)),
        open && h(CodeBlock, { content: open.text }),
        open && (open.from > 0 || open.more) && h("div", { style: { display: "flex", gap: 8 } },
            open.from > 0 && linkButton({ size: "small", variant: "secondary", onClick: () => showLines(f.path, open.from - 200) }, "Previous page"),
            open.more && linkButton({ size: "small", variant: "secondary", onClick: () => showLines(f.path, open.from + 200) }, "Next page")));
}
function LinkWindow({ link, close }) {
    const { key, name, state, problem, files, same, file } = link;
    const title = key ? `Update ${name}?` : state === "files" ? `Add ${file}?` : "Add a plugin from a link";
    const finish = take => {
        if (link.state === "done") return;
        if (take && (link.state !== "files" || link.same)) return;
        link.state = "done";
        if (take) {
            const ready = N.userPluginReview();
            showToast(ready ? (key ? "Now choose Save File or Cancel." : "Choose Save File or Cancel at the top of Plugins.") : "Check the pending download in Plugins and try again.", ready ? Toasts.Type.SUCCESS : Toasts.Type.FAILURE);
        }
        close();
    };
    const cancel = linkButton({ variant: "secondary", onClick: () => finish(false) }, state === "files" && same ? "Close" : "Cancel");
    const body = state === "loading" || state === "waiting" ? [h("span", {}, "Downloading...")] :
        state === "files" ? (same ? [h("span", {}, `${name} is up to date.`)] : [
            h("span", {}, "The preview shows recognized code files, not every file in an archive. Cinder asks before running new or changed code unless you enabled live reload for this plugin."),
            key && h("span", {}, "This replaces the installed file and moves the previous file to userplugins-removed. If only the archive changed, the same code keeps running. If the code changed, the previous version stops even if you decline the update."),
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
            state === "address" && linkButton({ onClick: download }, key ? "Try again" : "Download"),
            state === "files" && !same && linkButton({ onClick: () => finish(true) }, "Review in Plugins"),
            cancel));
}
const LINK_WINDOW = "cinder-plugin-link";
C.askLink = (key, name) => {
    if (hasModalOpen(LINK_WINDOW) || isModalWaiting(LINK_WINDOW)) return;
    const mine = link = { key, name, url: "", revision: 0, state: key ? "waiting" : "address", problem: "", files: [], open: new Map() };
    openModalWhenReady(props => h(LinkWindow, { link: mine, close: () => props.onClose() }), {
        modalKey: LINK_WINDOW,
        // Discord can accept the window and then drop it before it appears.
        onDrawn() { if (mine.state === "waiting") download(); },
        onCloseCallback() { if (link === mine) link = null; N.userPluginFetch("", ""); },
        onUnavailable() { link = null; showToast("This Discord can't show the window for it. Download the file, then use Add Plugin.", Toasts.Type.FAILURE); },
    });
};

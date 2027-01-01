// What the page of one of the user's own plugins does. The question before one runs is core/user_questions.h.
import { setTimeout } from "cinder/timers";
import { showToast, TextInput, Toasts } from "@webpack/common";
import { CodeBlock } from "@components/CodeBlock";
import { Button } from "@components/Button";
import { ModalRoot, ModalHeader, ModalContent, ModalFooter, openModalWhenReady } from "@utils/modal";
import { renderAll } from "cinder/ui";
import "cinder/vencordGlobals";

const C = globalThis.__cinder;
const { h } = C;
const N = globalThis.__native;

// "Add from a Link" (key ""), and "Check for an Update" of a plugin that came from one. The core downloads and keeps the
// file; here is the window: the address, which plugin when there are several (also in a zip of "Add Plugin"), then everything
// that is in it, and only then the plugins folder.
export const IP = "Cinder downloads this from the address you typed. That server sees your IP address.";
const ROWS = 50;   // plugins on one page: a copy of Vencord has hundreds
let link = null;   // { key, name, url, zip, revision, state: "address" | "waiting" | "loading" | "list" | "files", problem, list, search, at, files, open: Map<path, { text, more, from }> }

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
function show({ problem, list, files, name, same, from, commit, made, outside, missing, report }) {
    if (list) Object.assign(link, { problem, list, state: "list" });
    else Object.assign(link, { problem, files, same, file: name, from, commit, made, outside, missing, report, open: new Map(), state: !problem ? "files" : link.list ? "list" : "address" });
}
C.linkDone = said => {
    if (link?.state !== "loading") return;
    show(JSON.parse(said));
    redrawLink();
};
function pick(i) {
    link.problem = N.userPluginPick(i) ? "" : "This list has changed. Close this window and try again.";
    if (!link.problem) link.state = "loading";
    redrawLink();
}
const found = () => {
    const search = link.search.trim().toLowerCase();
    return link.list.map((p, i) => ({ ...p, i })).filter(p => `${p.name} ${p.at}`.toLowerCase().includes(search));
};
function turn(by) { link.at += by; redrawLink(); }
function PluginList() {
    const all = found(), shown = all.slice(link.at, link.at + ROWS);
    return h("div", { style: { display: "flex", flexDirection: "column", gap: 8 } },
        h("span", {}, `There are ${link.list.length} plugins here.`),
        h(TextInput, { id: "cinder-plugin-find", value: link.search, placeholder: "Find a plugin", onChange: v => { link.search = v; link.at = 0; redrawLink(); } }),
        // (above the rows, so the next page opens at its first, and each button keeps its place)
        all.length > ROWS && h("div", { style: { display: "flex", gap: 8, alignItems: "center" } },
            linkButton({ size: "small", variant: "secondary", disabled: !link.at, onClick: () => turn(-ROWS) }, "Previous page"),
            linkButton({ size: "small", variant: "secondary", disabled: link.at + ROWS >= all.length, onClick: () => turn(ROWS) }, "Next page"),
            h("span", {}, `${link.at + 1} to ${link.at + shown.length} of ${all.length}`)),
        ...shown.map(p => linkButton({ key: p.i, variant: "secondary", style: { textAlign: "left" }, onClick: () => pick(p.i) },
            `${p.name}${p.at && ` (${p.at})`}${p.ours ? " \u00b7 Cinder already has this one" : ""}`)),
        !all.length && h("span", {}, "None of them has this name."));
}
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
function LinkWindow({ close }) {
    if (!link) return null;
    const { key, name, state, problem, files, same, file, from, commit, made, outside, missing, report } = link;
    const title = key ? `Update ${name}?` : state === "files" ? `Add ${file}?` : link.list ? "Which plugin do you want?" : link.zip ? "Add a plugin from a zip" : "Add a plugin from a link";
    const active = link;
    const finish = take => {
        if (link !== active || active.state === "done") return;
        if (take && (active.state !== "files" || active.same)) return;
        active.state = "done";
        if (take) {
            const ready = N.userPluginReview();
            showToast(ready ? "Choose Save File or Cancel at the top of Plugins." : "Check the pending download in Plugins and try again.", ready ? Toasts.Type.SUCCESS : Toasts.Type.FAILURE);
        }
        close();
    };
    const cancel = linkButton({ variant: "secondary", onClick: () => finish(false) }, state === "files" && same ? "Close" : "Cancel");
    const wrong = problem && h("span", { style: { color: "var(--text-danger, #f23f43)" } }, problem);
    const which = (commit || "").split("\n").filter(Boolean).map(line => h("span", {}, line));
    const ASKS = "Cinder asks before running new or changed code unless you enabled live reload for this plugin.";
    const body = state === "loading" || state === "waiting" ? [h("span", {}, link.list ? "Reading the plugin..." : "Downloading...")] :
        state === "list" ? [wrong, h(PluginList)] :
        state === "files" ? (same ? [h("span", {}, `${name} is up to date.`), ...which] : [
            from && h("span", {}, `From ${from}.`),
            ...which,
            h("span", {}, made ? `${files.length === 1 ? "This file is" : `These ${files.length} files are`} all that is saved. ${ASKS}` : `The preview shows recognized code files, not every file in an archive. ${ASKS}`),
            outside?.length > 0 && h("span", {}, `It also asks for files outside of its folder. They aren't added, so it may not start: ${outside.join(", ")}`),
            missing?.length > 0 && h("span", {}, `It also imports files that Cinder doesn't add, so it may not start: ${missing.join(", ")}`),
            report && h("div", { style: { display: "flex", flexDirection: "column", gap: 4 } },   // (core/report_words.h)
                ...[report.title, report.headline].map(line => h("span", { style: { fontWeight: 600 } }, line)),
                ...report.lines.map(line => h("span", {}, line))),
            key && h("span", {}, "This replaces the installed file and moves the previous file to userplugins-removed. If only the archive changed, the same code keeps running. If the code changed, the previous version stops even if you decline the update."),
            ...files.map(f => h(LinkedFile, { f })),
        ]) : [
            !key && !link.zip && h("span", {}, "Paste the address of a plugin: its page on GitHub, or a .tsx, .ts, .jsx, .js or .zip file."),
            !key && !link.zip && h(TextInput, { id: "cinder-plugin-link", value: link.url, placeholder: "github.com/name/plugin", onChange: v => { link.url = v; } }),
            wrong,
            !link.zip && h("span", {}, IP),
        ];
    return h(ModalRoot, {},
        h(ModalHeader, {}, h("span", { style: { fontSize: 22, fontWeight: 700 } }, title)),
        h(ModalContent, { style: { gap: 12 } }, ...body),
        h(ModalFooter, {},
            state === "address" && !link.zip && linkButton({ onClick: download }, key ? "Try again" : "Download"),
            state === "files" && link.list && linkButton({ variant: "secondary", onClick: () => { link.state = "list"; redrawLink(); } }, "Back to the list"),
            state === "files" && !same && linkButton({ onClick: () => finish(true) }, "Review in Plugins"),
            cancel));
}
function askWindow(start, said) {
    link = { key: "", name: "", url: "", revision: 0, state: "address", problem: "", files: [], open: new Map(), search: "", at: 0, ...start };
    if (said) show(JSON.parse(said));
    openModalWhenReady(props => h(LinkWindow, { close: () => props.onClose() }), {
        modalKey: "cinder-plugin-link",
        // Discord can accept the window and then drop it before it appears.
        onDrawn() { if (link?.state === "waiting") download(); },
        onCloseCallback() { link = null; N.userPluginFetch("", ""); },
        onUnavailable() {
            const zip = link?.zip;
            link = null;
            setTimeout(() => link || N.userPluginFetch("", ""), 0);   // (the core may be about to keep a zip for this window)
            showToast(zip ? "This Discord can't show the window for it. Make a zip of the plugin's own folder, then use Add Plugin." : "This Discord can't show the window for it. Download the file, then use Add Plugin.", Toasts.Type.FAILURE);
        },
    });
}
C.askLink = (key, name) => { if (!link) askWindow({ key, name, state: key ? "waiting" : "address" }); };
// "Add Plugin" with a zip that has the plugin somewhere inside, or several. said: as linkDone's. False: the window is in use.
C.askZip = said => {
    if (link) return false;
    askWindow({ zip: true }, said);
    return true;
};

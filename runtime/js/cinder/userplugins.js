// What the page of one of the user's own plugins does. The question before one runs is core/user_questions.h.
import { showToast, Toasts } from "@webpack/common";
import { Button } from "@components/Button";
import { ModalRoot, ModalHeader, ModalContent, ModalFooter, openModalWhenReady } from "@utils/modal";
import { NoticeColors, showNotice } from "@api/Notices";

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

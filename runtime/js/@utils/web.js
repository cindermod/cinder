/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/web.ts, through the system's own dialogs instead of a page's.
import { contentTypeOf, openFile, saveFile as save } from "@api/Upload";
import { showToast, Toasts } from "@webpack/common";

// Vencord's two never fail: a plugin goes on as if nothing was chosen. So the person is told here.
const failed = (words, e) => {
    console.error(words, e);
    showToast(words, Toasts.Type.FAILURE);
};

export function saveFile(file) {
    save({ name: file.name, data: file }).catch(e => failed("The file couldn't be saved.", e));
}

// The dialog shows every file: like the browser's list of types, mimeTypes is only a wish. What the plugin does with the file
// is its own: it gets it whether or not somebody is logged in, as in Vencord.
export async function chooseFile(mimeTypes) {   // eslint-disable-line no-unused-vars
    try {
        const file = await openFile({ forUpload: false });
        return file && new File([file.data], file.name, { type: contentTypeOf(file.name) });
    } catch (e) {
        failed("The file couldn't be opened.", e);
        return null;
    }
}

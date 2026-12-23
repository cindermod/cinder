/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/web.ts. The system's Open dialog; there is no dialog to save a file yet.
import { openFile } from "@api/Upload";
import { notHere } from "cinder/missing";

export function saveFile() { notHere("saveFile", "nothing was saved"); }
// The file picked, whatever its type, or null.
export async function chooseFile() {
    const picked = await openFile();
    return picked && new File([picked.data], picked.name);
}

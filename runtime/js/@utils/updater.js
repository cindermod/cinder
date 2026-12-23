/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/updater.ts. Cinder updates itself (Settings, Cinder, Updater), so there is never one for a
// plugin to find here.
import { Logger } from "@utils/Logger";
import { noAction, notHere } from "cinder/missing";

export const UpdateLogger = new Logger("Updater");
export const isOutdated = false, isNewer = false, updateError = undefined, changes = [];
export async function checkForUpdates() { notHere("checkForUpdates", "Cinder updates itself"); return false; }
export const update = noAction("update", "Cinder updates itself");
export const getRepo = noAction("getRepo");
export async function maybePromptToUpdate() { notHere("maybePromptToUpdate", "Cinder updates itself"); }

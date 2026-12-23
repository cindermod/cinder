/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/settings/tabs/plugins/components/Common.tsx
import { Paragraph } from "@components/Paragraph";
import { wordsFromCamel, wordsToTitle } from "@utils/text";
const { h } = globalThis.__cinder;

export const resolveError = valid => typeof valid === "string" ? valid : valid ? null : "Invalid input provided";
export function SettingsSection({ name, id, description, error, inlineSetting, children }) {
    return h("div", { style: { display: "flex", flexDirection: "column", gap: 4, width: "100%" } },
        h("div", { style: { display: "flex", flexDirection: inlineSetting ? "row" : "column", justifyContent: "space-between", gap: 8, width: "100%" } },
            h("div", { style: { display: "flex", flexDirection: "column" } },
                h(Paragraph, { size: "md", weight: "medium" }, name ?? wordsToTitle(wordsFromCamel(id))), description ? h(Paragraph, {}, description) : null),
            children),
        error ? h(Paragraph, { style: { color: "var(--status-danger, #f23f43)" } }, error) : null);
}

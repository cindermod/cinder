/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/CheckedTextInput.tsx. validate(text) is true, or what is wrong with it.
import { TextInput, useState } from "@webpack/common";
const C = globalThis.__cinder;
export function CheckedTextInput({ initialValue, onChange, validate }) {
    const [value, setValue] = useState(initialValue);
    const [error, setError] = useState();
    return C.h("div", { style: { display: "flex", flexDirection: "column", gap: 4 } },
        C.h(TextInput, {
            value, onChange: v => {
                setValue(v);
                const res = validate(v);
                setError(res === true ? undefined : res);
                if (res === true) onChange(v);
            },
        }), error ? C.h("div", { style: { fontSize: 12, color: "var(--status-danger, #f23f43)" } }, error) : null);
}

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/CheckedTextInput.tsx. What is wrong stands below the field.
import { TextInput } from "@webpack/common";
const C = globalThis.__cinder;

export function CheckedTextInput({ initialValue, onChange, validate }) {
    const [value, setValue] = C.useState(initialValue);
    const [error, setError] = C.useState();
    return C.h("div", null,
        C.h(TextInput, {
            type: "text", value,
            onChange(v) {
                setValue(v);
                const res = validate(v);
                setError(res === true ? undefined : res);
                if (res === true) onChange(v);
            },
        }),
        error ? C.h("div", { role: "alert", style: { marginTop: 4, fontSize: 12, color: "var(--text-feedback-critical, #f23f43)" } }, error) : null);
}

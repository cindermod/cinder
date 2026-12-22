/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/ConfirmModal.tsx (its reimplementation of Discord's ConfirmModal).
// The first of the two buttons counts, from its click on: a button is drawn as disabled only a moment
// later here, and a second click comes before that. It is free again when onConfirm fails.
import { Modal, useEffect, useRef, useState, Checkbox } from "@webpack/common";
const C = globalThis.__cinder;

export function ConfirmModal({ confirmText, cancelText, checkboxProps, onConfirm, onCancel, onCloseCallback, variant = "critical", ...modalProps }) {
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState();
    const answered = useRef(false);
    const closeCallback = useRef(onCloseCallback);
    closeCallback.current = onCloseCallback;
    useEffect(() => () => closeCallback.current?.(), []);

    const cancel = () => {
        if (answered.current) return;
        answered.current = true;
        onCancel?.();
        modalProps.onClose?.();
    };
    async function confirm() {
        if (answered.current) return;
        answered.current = true;
        setError(undefined);
        setLoading(true);
        try {
            await onConfirm?.(setError);
            modalProps.onClose?.();
        } catch (cause) {
            answered.current = false;
            setLoading(false);
            setError(m => m ?? "Something went wrong.");
            throw cause;
        }
    }
    return Modal({
        actions: [
            { text: cancelText ?? "Cancel", variant: "secondary", onClick: cancel, disabled: loading },
            { text: confirmText, variant: variant === "critical" ? "critical-primary" : variant, onClick: confirm, disabled: loading },
        ],
        actionBarInput: checkboxProps && Checkbox({ value: checkboxProps.checked, onChange: (_, v) => checkboxProps.onChange?.(v), children: checkboxProps.label ?? "Don't show again" }),
        notice: error != null ? { message: error, type: "critical" } : undefined,
        ...modalProps,
    });
}

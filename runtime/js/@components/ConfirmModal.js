/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/ConfirmModal.tsx (its reimplementation of Discord's ConfirmModal).
// The first of the two buttons counts, from its click on: a button is drawn as disabled only a moment
// later here, and a second click comes before that. It is free again when onConfirm fails.
// cancelWhileConfirming (Cinder's own): Cancel goes on working while onConfirm runs. Only for a caller whose
// onConfirm looks again before it does something and then stops, as PauseInvitesForever's does.
import { Modal, useEffect, useRef, useState, Checkbox } from "@webpack/common";
const C = globalThis.__cinder;

export function ConfirmModal({ confirmText, cancelText, checkboxProps, onConfirm, onCancel, onCloseCallback, variant = "critical", cancelWhileConfirming = false, ...modalProps }) {
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState();
    const answered = useRef("");   // "yes" or "no", from the click on
    const closeCallback = useRef(onCloseCallback);
    closeCallback.current = onCloseCallback;
    useEffect(() => () => closeCallback.current?.(), []);

    const cancel = () => {
        if (answered.current === "no" || (answered.current && !cancelWhileConfirming)) return;
        answered.current = "no";
        onCancel?.();
        modalProps.onClose?.();
    };
    async function confirm() {
        if (answered.current) return;
        answered.current = "yes";
        setError(undefined);
        setLoading(true);
        try {
            await onConfirm?.(setError);
            if (answered.current === "yes") modalProps.onClose?.();   // (cancelled meanwhile: closed already)
        } catch (cause) {
            if (answered.current === "yes") {
                answered.current = "";
                setLoading(false);
                setError(m => m ?? "Something went wrong.");
            }
            throw cause;
        }
    }
    return Modal({
        actions: [
            { text: cancelText ?? "Cancel", variant: "secondary", onClick: cancel, disabled: loading && !cancelWhileConfirming },
            { text: confirmText, variant: variant === "critical" ? "critical-primary" : variant, onClick: confirm, disabled: loading },
        ],
        actionBarInput: checkboxProps && Checkbox({ value: checkboxProps.checked, onChange: (_, v) => checkboxProps.onChange?.(v), children: checkboxProps.label ?? "Don't show again" }),
        notice: error != null ? { message: error, type: "critical" } : undefined,
        ...modalProps,
    });
}

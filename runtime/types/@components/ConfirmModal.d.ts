import type { ModalProps } from "@utils/modal";
import type { ReactNode } from "react";

export interface ConfirmModalProps extends Partial<ModalProps> {
    title: ReactNode;
    subtitle?: ReactNode;
    confirmText: string;
    cancelText?: string;
    variant?: "critical" | "primary" | (string & {});
    checkboxProps?: { checked: boolean; onChange?(checked: boolean): void; label?: ReactNode };
    /** Still open while it works; setError shows a sentence and keeps it open. */
    onConfirm?(setError: (message: ReactNode) => void): unknown;
    onCancel?(): void;
    onCloseCallback?(): void;
    cancelWhileConfirming?: boolean;
    children?: ReactNode;
    [prop: string]: any;
}
export function ConfirmModal(props: ConfirmModalProps): ReactNode;

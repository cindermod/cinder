import type { ReactElement, ReactNode } from "react";
import type { ModalProps } from "@utils/modal";
import type { ModalSizeName } from "@webpack/common";

/** What a window with a question can have. */
export interface ConfirmModalProps extends Partial<ModalProps> {
    title: ReactNode;
    subtitle?: ReactNode;
    children?: ReactNode;
    /** The text on the button that does it. */
    confirmText: string;
    /** `"Cancel"` if you leave it out. */
    cancelText?: string;
    /** `"critical"` (red) if you leave it out. */
    variant?: "critical" | "primary" | "secondary" | (string & {});
    size?: ModalSizeName;
    /** Runs when the person agrees. The window closes when it is done; `setError` shows a text and keeps it open if you throw. */
    onConfirm?(setError: (message: ReactNode) => void): unknown;
    onCancel?(): void;
    /** Runs when the window is gone, whatever the answer was. */
    onCloseCallback?(): void;
    /** A box to tick, "Don't show again" if it has no label. */
    checkboxProps?: { checked: boolean; label?: ReactNode; onChange?(checked: boolean): void; };
    /** Cinder's own: Cancel still works while `onConfirm` runs. */
    cancelWhileConfirming?: boolean;
}
/**
 * A window with a question and two buttons. `confirmAction()` from @utils/discord is the shorter way.
 * @example
 * openModal(props => <ConfirmModal {...props} title="Delete it?" confirmText="Delete" onConfirm={remove} />);
 */
export function ConfirmModal(props: ConfirmModalProps): ReactElement;

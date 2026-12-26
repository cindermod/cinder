import type { CSSProperties, HTMLProps, ReactElement, ReactNode } from "react";

/** How wide a window is: 440, 600 or 800 pixels, or as wide as what is in it. */
export const ModalSize: { SMALL: "small"; MEDIUM: "medium"; LARGE: "large"; DYNAMIC: "dynamic"; };
export type ModalSizeName = "small" | "medium" | "large" | "dynamic" | "sm" | "md" | "lg" | "xl";
export const ModalTransitionState: { ENTERING: 0; ENTERED: 1; EXITING: 2; EXITED: 3; HIDDEN: 4; };
/** What your function gets. Hand it on: `<ModalRoot {...props}>`. */
export interface ModalProps {
    /** Always `ModalTransitionState.ENTERED`: windows have no animation. */
    transitionState: number;
    /** Closes the window. */
    onClose(): void;
}
export interface ModalOptions {
    /** A window with the same key is opened only once. */
    modalKey?: string;
    /** Runs when the window is closed, whoever closed it. */
    onCloseCallback?(): void;
    /** Cinder's own: runs when it is on screen for the first time. */
    onDrawn?(): void;
    /** Cinder's own: runs instead of `onCloseCallback` when it went away before it was on screen. */
    onDropped?(): void;
    [name: string]: unknown;
}
/**
 * Opens a window. Gives its key for `closeModal()`.
 * @example
 * openModal(props => (
 *     <ModalRoot {...props}>
 *         <ModalContent>Hi</ModalContent>
 *     </ModalRoot>
 * ));
 */
export function openModal(render: (props: ModalProps) => ReactNode, options?: ModalOptions): string;
/** Cinder's own: the same for a window that opens by itself. It waits until Discord can show one. */
export function openModalWhenReady(render: (props: ModalProps) => ReactNode, options?: ModalOptions): string;
/** Waits for `factory()`, which gives the function that draws. */
export function openModalLazy(factory: () => Promise<(props: ModalProps) => ReactNode>, options?: ModalOptions): Promise<string>;
export function closeModal(key: string): void;
/** Closes the windows of all plugins. */
export function closeAllModals(): void;
export function hasModalOpen(key: string): boolean;
/** Cinder's own: does `openModalWhenReady()` still wait with this one? */
export function isModalWaiting(key: string): boolean;
/** @deprecated Not on Cinder. Use `openImageModal()` from @utils/discord. */
export function openMediaModal(...args: unknown[]): void;

/** The window itself. */
export function ModalRoot(props: Partial<ModalProps> & { size?: ModalSizeName; style?: CSSProperties; children?: ReactNode; }): ReactElement;
/** The top of the window. */
export function ModalHeader(props: { separator?: boolean; style?: CSSProperties; children?: ReactNode; }): ReactElement;
/** The middle. It scrolls when there is a lot in it. */
export function ModalContent(props: { style?: CSSProperties; children?: ReactNode; }): ReactElement;
/** The bottom, for the buttons. */
export function ModalFooter(props: { style?: CSSProperties; children?: ReactNode; }): ReactElement;
/** The cross in the corner. */
export function ModalCloseButton(props: Pick<HTMLProps, "onClick" | "style">): ReactElement;
export const Modals: {
    ModalRoot: typeof ModalRoot; ModalHeader: typeof ModalHeader; ModalContent: typeof ModalContent; ModalFooter: typeof ModalFooter;
    ModalCloseButton: typeof ModalCloseButton;
};
export const ModalAPI: {
    openModal: typeof openModal; openModalLazy: typeof openModalLazy; closeModal: typeof closeModal; closeAllModals: typeof closeAllModals;
};

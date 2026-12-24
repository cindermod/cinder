import type { CSSProperties, ReactNode } from "react";

export const ModalSize: { readonly SMALL: "small"; readonly MEDIUM: "medium"; readonly LARGE: "large"; readonly DYNAMIC: "dynamic" };
export type ModalSize = "small" | "medium" | "large" | "dynamic" | "sm" | "md" | "lg" | "xl";
export const ModalTransitionState: { readonly ENTERING: 0; readonly ENTERED: 1; readonly EXITING: 2; readonly EXITED: 3; readonly HIDDEN: 4 };
export interface ModalProps { transitionState: number; onClose(): void; }
export type RenderFunction = (props: ModalProps) => ReactNode;
export interface ModalOptions { modalKey?: string; onCloseRequest?(): void; onCloseCallback?(): void; }
/** For openModalWhenReady. */
export interface ModalWhenReadyOptions extends ModalOptions {
    /** The user closed it. What is remembered or sent then belongs here: quitting Discord closes windows too. */
    onSeen?(): void;
    /** Discord took it. */
    onOpen?(): void;
    /** It is on the screen for the first time. */
    onDrawn?(): void;
    /** Discord took none in time: say it in another way. */
    onUnavailable?(): void;
    /** Asked before each try: false ends the wait. */
    stillWanted?(): boolean;
}

/**
 * A window of the plugin's own. Gives its key.
 *
 *     openModal(props => <ModalRoot {...props}><ModalContent>Hello</ModalContent></ModalRoot>);
 */
export function openModal(render: RenderFunction, options?: ModalOptions): string;
/** Cinder only: for a window that opens by itself at the start, when Discord may not have drawn anything yet. */
export function openModalWhenReady(render: RenderFunction, options?: ModalWhenReadyOptions): string;
export function openModalLazy(factory: () => Promise<RenderFunction>, options?: ModalOptions): Promise<string>;
export function closeModal(key: string): void;
export function closeAllModals(): void;
export function hasModalOpen(key: string): boolean;
/** Cinder only: whether it still waits in openModalWhenReady. */
export function isModalWaiting(key: string): boolean;
/** @deprecated Not on Phoenix: use openImageModal from @utils/discord. */
export function openMediaModal(props: any): void;

interface PartProps { children?: ReactNode; style?: CSSProperties; className?: string; }
export function ModalRoot(props: Partial<ModalProps> & PartProps & { size?: ModalSize; [prop: string]: any }): ReactNode;
export function ModalHeader(props: PartProps & { separator?: boolean }): ReactNode;
/** Scrolls when it is higher than 520 px. */
export function ModalContent(props: PartProps): ReactNode;
export function ModalFooter(props: PartProps): ReactNode;
export function ModalCloseButton(props: { onClick(): void; style?: CSSProperties; className?: string }): ReactNode;
export const Modals: {
    ModalRoot: typeof ModalRoot; ModalHeader: typeof ModalHeader; ModalContent: typeof ModalContent;
    ModalFooter: typeof ModalFooter; ModalCloseButton: typeof ModalCloseButton;
};
export const ModalAPI: { openModal: typeof openModal; openModalLazy: typeof openModalLazy; closeModal: typeof closeModal; closeAllModals: typeof closeAllModals };

import type { ConfirmModalProps } from "@components/ConfirmModal";

/** Tells the user to restart Discord: Cinder can't do it for a plugin. type is ignored. */
export function promptToRestart(type?: string, options?: Partial<ConfirmModalProps>): void;

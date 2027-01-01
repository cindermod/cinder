// Discord has no web page here, so style sheets do nothing: these are there so that a plugin with one loads.

export { classNameFactory } from "@utils/css";
/** Does nothing here, and gives `false`: nothing was changed. */
export function enableStyle(name: string): boolean;
/** Does nothing here, and gives `false`: nothing was changed. */
export function disableStyle(name: string): boolean;
/** Does nothing here, and gives `false`: nothing was changed. */
export function toggleStyle(name: string): boolean;
/** Always `false`: no style sheet is ever on. */
export function isStyleEnabled(name: string): boolean;
/** Does nothing here. */
export function setStyleClassNames(name: string, classNames: Record<string, string>, recompile?: boolean): void;
/** For `createAndAppendStyle()`. What is put into it is nowhere to be seen. */
export const managedStyleRootNode: { append(...nodes: unknown[]): void; appendChild<T>(node: T): T; };

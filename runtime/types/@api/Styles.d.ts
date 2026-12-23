// Phoenix has no CSS. Only the class names are made, style with inline styles.
export { classNameFactory, classNameToSelector, createAndAppendStyle } from "@utils/css";

/** @deprecated There is no page. */
export const vencordRootNode: null;
/** @deprecated There is no page. */
export const coreStyleRootNode: null;
/** @deprecated There is no page. */
export const managedStyleRootNode: null;
/** @deprecated There is no page. */
export const userStyleRootNode: null;
export interface Style { name: string; source: string; classNames: Record<string, string>; dom: null; }
/** @deprecated Always empty. */
export const styleMap: Map<string, Style>;
/** @deprecated Not on Phoenix: an empty one. */
export function requireStyle(name: string): Style;
/** @deprecated Not on Phoenix: does nothing. */
export function enableStyle(name: string): false;
/** @deprecated Not on Phoenix: does nothing. */
export function disableStyle(name: string): false;
/** @deprecated Not on Phoenix: does nothing. */
export function toggleStyle(name: string): false;
/** @deprecated Not on Phoenix: always false. */
export function isStyleEnabled(name: string): false;
/** @deprecated Not on Phoenix: does nothing. */
export function setStyleClassNames(name: string, classNames: Record<string, string>, recompile?: boolean): void;
/** @deprecated Not on Phoenix: does nothing. */
export function compileStyle(style: Style): void;

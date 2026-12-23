// The types of React that plugins use, for `import type { ReactNode } from "react"`. Cinder has no
// React: elements are Cinder's own (js/cinder/ui.js), and hooks come from @webpack/common.

/** What JSX makes: a tag with its props. Phoenix draws it, there is no DOM. */
export interface ReactElement<P = any> {
    type: string;
    props: P;
}
export type ReactNode = ReactElement | string | number | bigint | boolean | null | undefined | readonly ReactNode[];
export type PropsWithChildren<P = {}> = P & { children?: ReactNode };
export type FunctionComponent<P = {}> = (props: P) => ReactNode;
export type FC<P = {}> = FunctionComponent<P>;
export type ComponentType<P = {}> = FunctionComponent<P>;
export type ComponentProps<T> = T extends (props: infer P) => any ? P : T extends keyof JSX.IntrinsicElements ? JSX.IntrinsicElements[T] : never;
export type ComponentPropsWithoutRef<T> = ComponentProps<T>;
export type Key = string | number;
export interface MutableRefObject<T> { current: T; }
export interface RefObject<T> { readonly current: T | null; }
export type Dispatch<A> = (value: A) => void;
export type SetStateAction<S> = S | ((previous: S) => S);
export type DependencyList = readonly unknown[];
export type EffectCallback = () => void | (() => void);

/** A length in px, or "100%" and the like where it says so in docs/writing-plugins.md. */
export type Length = number | string;

/** The CSS that Cinder draws. Anything else is taken and does nothing. */
export interface CSSProperties {
    display?: "flex" | "block" | "inline" | "inline-flex" | "none" | (string & {});
    flexDirection?: "row" | "column" | (string & {});
    justifyContent?: string;
    alignItems?: string;
    gap?: Length;
    width?: Length;
    height?: Length;
    maxHeight?: Length;
    padding?: Length;
    paddingTop?: Length;
    paddingRight?: Length;
    paddingBottom?: Length;
    paddingLeft?: Length;
    margin?: Length;
    marginTop?: Length;
    marginRight?: Length;
    marginBottom?: Length;
    marginLeft?: Length;
    position?: "absolute" | "relative" | (string & {});
    top?: Length;
    right?: Length;
    bottom?: Length;
    left?: Length;
    zIndex?: number;
    overflow?: "auto" | "scroll" | "hidden" | (string & {});
    overflowY?: "auto" | "scroll" | "hidden" | (string & {});
    /** `#rgb`, `#rrggbb(aa)`, `rgb()`, `rgba()` or one of Discord's variables: `var(--text-muted)`. */
    color?: string;
    background?: string;
    backgroundColor?: string;
    borderRadius?: Length;
    fontSize?: Length;
    fontWeight?: number | string;
    textAlign?: "center" | (string & {});
    textTransform?: "uppercase" | (string & {});
    [property: string]: string | number | undefined;
}

/** The event an element's handler gets. There is no DOM under it. */
export interface SyntheticEvent {
    currentTarget: any;
    target: any;
    preventDefault(): void;
    stopPropagation(): void;
    [field: string]: any;
}
export interface MouseEvent<_T = unknown> extends SyntheticEvent {
    ctrlKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
    metaKey: boolean;
}
export interface ChangeEvent<_T = unknown> extends SyntheticEvent {
    currentTarget: { value: string; [field: string]: any };
    target: { value: string; [field: string]: any };
}
export interface KeyboardEvent<_T = unknown> extends SyntheticEvent {
    key: string;
    code: string;
    keyCode: number;
    ctrlKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
    metaKey: boolean;
    /** The key is held down. */
    repeat: boolean;
}
export type MouseEventHandler<T = unknown> = (event: MouseEvent<T>) => void;

/** The props any element takes. */
export interface HTMLAttributes<_T = unknown> {
    children?: ReactNode;
    style?: CSSProperties;
    id?: string;
    /** Phoenix has no CSS. Only the names of `Margins` (@components/margins) do something. */
    className?: string;
    title?: string;
    /** The left button. */
    onClick?(event: MouseEvent): void;
    /** The right button. Open a menu with `ContextMenuApi.openContextMenu(event, ...)`. */
    onContextMenu?(event: MouseEvent): void;
    onMouseEnter?(event: MouseEvent): void;
    onMouseLeave?(event: MouseEvent): void;
    [attribute: `aria-${string}` | `data-${string}`]: unknown;
}
/** `<input>` (text types) and `<textarea>` are Phoenix's own text fields. */
export interface InputHTMLAttributes<T = unknown> extends HTMLAttributes<T> {
    type?: string;
    name?: string;
    value?: string | number;
    defaultValue?: string | number;
    placeholder?: string;
    disabled?: boolean;
    onChange?(event: ChangeEvent): void;
    onInput?(event: ChangeEvent): void;
}
/** Drawn from a public https link or a data: link. Until it has loaded the box is empty. */
export interface ImgHTMLAttributes<T = unknown> extends HTMLAttributes<T> {
    src?: string;
    alt?: string;
    width?: Length;
    height?: Length;
}
/** An icon in one colour: `fill` or `color`, else the colour of the text around it. */
export interface SVGProps<T = unknown> extends HTMLAttributes<T> {
    width?: Length;
    height?: Length;
    viewBox?: string;
    fill?: string;
    color?: string;
    [attribute: string]: any;
}

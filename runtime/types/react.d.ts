// The names of React's types, so that `import type { ReactNode } from "react"` works as in Vencord's plugins. Only types:
// Cinder draws elements itself and has no React. The functions (useState and the others) come from "@webpack/common".

declare module "react" {
    export type Key = string | number;

    /** What JSX makes: `<span>Hi</span>`. */
    export interface ReactElement<P = any> {
        type: any;
        props: P;
        key?: Key | null;
    }

    /** Everything that can stand between two tags. `null`, `undefined` and `false` draw nothing. */
    export type ReactNode = ReactElement | string | number | bigint | boolean | null | undefined | Iterable<ReactNode>;

    /** A function that gets props and gives back elements. */
    export interface FunctionComponent<P = {}> {
        (props: P): ReactNode;
        displayName?: string;
    }
    export type FC<P = {}> = FunctionComponent<P>;
    /** Cinder only knows components that are functions, no classes. */
    export type ComponentType<P = {}> = FunctionComponent<P>;
    export type JSXElementConstructor<P> = (props: P) => ReactNode;
    export type PropsWithChildren<P = unknown> = P & { children?: ReactNode };
    export type ComponentProps<T> = T extends (props: infer P) => any ? P : T extends keyof JSX.IntrinsicElements ? JSX.IntrinsicElements[T] : {};

    /** What `useRef` gives: a box whose `current` you can read and change. */
    export interface RefObject<T> { current: T }
    export type MutableRefObject<T> = RefObject<T>;
    export type Dispatch<A> = (value: A) => void;
    export type SetStateAction<S> = S | ((before: S) => S);
    export type DependencyList = readonly unknown[];
    export type EffectCallback = () => void | (() => void);
    export type Reducer<S, A> = (state: S, action: A) => S;

    /** A click on something that your plugin draws. */
    export type MouseEvent<T = any> = globalThis.MouseEvent;
    /** Something was typed: read it from `event.currentTarget.value`. */
    export interface ChangeEvent<T = any> {
        readonly target: { readonly value: string };
        readonly currentTarget: { readonly value: string };
    }
    export type FormEvent<T = any> = ChangeEvent<T>;
    export type MouseEventHandler<T = any> = (event: MouseEvent<T>) => void;

    /** A length: a number of pixels, or a text such as "12px". */
    type Length = number | (string & {});

    /** The styles that Cinder can draw. Anything else in here is left out when Discord draws. */
    export interface CSSProperties {
        /** "red", "#ff8800" or one of Discord's own: "var(--text-danger)". */
        color?: string;
        background?: string;
        backgroundColor?: string;
        fontSize?: Length;
        /** For example 600 or "bold". */
        fontWeight?: number | string;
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
        /** Pixels or "100%". */
        width?: Length;
        height?: Length;
        /** Pixels or "100vh". */
        maxHeight?: Length;
        borderRadius?: Length;
        gap?: Length;
        display?: string;
        flexDirection?: "row" | "column" | (string & {});
        justifyContent?: string;
        alignItems?: string;
        position?: "absolute" | "relative" | (string & {});
        top?: Length;
        right?: Length;
        bottom?: Length;
        left?: Length;
        overflow?: string;
        overflowY?: string;
        textAlign?: string;
        textTransform?: string;
        whiteSpace?: string;
        zIndex?: number | string;
        /** Other styles are allowed, so that a plugin from Vencord works, but Cinder doesn't draw them. */
        [style: string]: string | number | undefined;
    }

    /** What every tag takes. */
    export interface HTMLAttributes<T = any> {
        key?: Key;
        children?: ReactNode;
        id?: string;
        /** Discord has no style sheets of yours. Only the classes of `Margins` from `@components/margins` do something. */
        className?: string;
        style?: CSSProperties;
        title?: string;
        role?: string;
        /** Cinder's own: the background while the mouse is over an element that has onClick. */
        hoverBackground?: string;
        onClick?(event: MouseEvent<T>): void;
        onContextMenu?(event: MouseEvent<T>): void;
        onMouseEnter?(event: MouseEvent<T>): void;
        onMouseLeave?(event: MouseEvent<T>): void;
        "aria-label"?: string;
        "aria-hidden"?: boolean | "true" | "false";
        [attribute: `aria-${string}` | `data-${string}`]: any;
    }
    export type HTMLProps<T = any> = HTMLAttributes<T> & { [name: string]: any };

    export namespace JSX {
        type Element = globalThis.JSX.Element;
        type IntrinsicElements = globalThis.JSX.IntrinsicElements;
        type ElementType = globalThis.JSX.ElementType;
    }
}

/** React's types under the name that Vencord's plugins use: `React.ReactNode`. The functions are in `React` from "@webpack/common". */
declare namespace React {
    type Key = import("react").Key;
    type ReactNode = import("react").ReactNode;
    type ReactElement<P = any> = import("react").ReactElement<P>;
    type FC<P = {}> = import("react").FC<P>;
    type FunctionComponent<P = {}> = import("react").FunctionComponent<P>;
    type ComponentType<P = {}> = import("react").ComponentType<P>;
    type PropsWithChildren<P = unknown> = import("react").PropsWithChildren<P>;
    type CSSProperties = import("react").CSSProperties;
    type MouseEvent<T = any> = import("react").MouseEvent<T>;
    type ChangeEvent<T = any> = import("react").ChangeEvent<T>;
    type RefObject<T> = import("react").RefObject<T>;
    type HTMLProps<T = any> = import("react").HTMLProps<T>;
}

declare namespace JSX {
    type Element = import("react").ReactElement;
    type ElementType = string | ((props: any) => import("react").ReactNode);
    interface ElementChildrenAttribute { children: {} }
    interface IntrinsicAttributes { key?: import("react").Key }

    type Tag = import("react").HTMLAttributes;

    interface ImageTag extends Tag {
        /** An https address or a "data:" text. */
        src?: string;
        alt?: string;
        width?: number | string;
        height?: number | string;
    }
    interface LinkTag extends Tag {
        href?: string;
        target?: string;
        rel?: string;
    }
    interface ButtonTag extends Tag {
        disabled?: boolean;
        type?: string;
    }
    interface FieldTag extends Tag {
        name?: string;
        value?: string | number;
        defaultValue?: string | number;
        placeholder?: string;
        disabled?: boolean;
        maxLength?: number;
        /** What was typed is in `event.currentTarget.value`. */
        onChange?(event: import("react").ChangeEvent): void;
        /** What was typed is in `event.currentTarget.value`. */
        onInput?(event: import("react").ChangeEvent): void;
    }
    interface InputTag extends FieldTag {
        /** Cinder draws fields for text. For a switch use `Switch` from `@components/Switch`. */
        type?: "text" | "search" | "url" | "email" | "number" | "tel" | "password" | "datetime-local" | "date" | "time" | (string & {});
    }
    /** A shape inside `<svg>`, with the names of SVG: `d`, `fill`, `viewBox` and so on. */
    interface ShapeTag extends Tag { [attribute: string]: any }

    /** The tags that Cinder draws. A tag that isn't here is drawn like a `div`. */
    interface IntrinsicElements {
        div: Tag; p: Tag; section: Tag; h1: Tag; h2: Tag; h3: Tag; h4: Tag; h5: Tag; h6: Tag; ul: Tag; ol: Tag; li: Tag; br: Tag; hr: Tag; pre: Tag;
        /** Text inside a line. */
        span: Tag;
        strong: Tag; b: Tag; em: Tag; i: Tag; u: Tag; s: Tag; small: Tag; code: Tag; label: Tag; time: Tag & { dateTime?: string };
        /** A link. `Link` from `@components/Link` looks like Discord's. */
        a: LinkTag;
        /** Something to press. `Button` from `@components/Button` looks like Discord's. */
        button: ButtonTag;
        img: ImageTag;
        input: InputTag;
        textarea: FieldTag & { rows?: number };
        svg: ShapeTag; path: ShapeTag; g: ShapeTag; circle: ShapeTag; rect: ShapeTag; ellipse: ShapeTag; line: ShapeTag; polygon: ShapeTag; polyline: ShapeTag;
        defs: ShapeTag; mask: ShapeTag; clipPath: ShapeTag; use: ShapeTag; text: ShapeTag; linearGradient: ShapeTag; stop: ShapeTag;
        /** One of Discord's own icons. `PhoenixIcon` from `@components/PhoenixIcon` makes it. */
        "phoenix-icon": ShapeTag;
    }
}

// Discord's components as @webpack/common exports them, drawn as Cinder elements.
import type { User } from "@vencord/discord-types";
import type { CSSProperties, HTMLAttributes, MouseEvent, ReactNode } from "react";

export function Clickable(props: HTMLAttributes & { tag?: string; innerRef?: any }): ReactNode;
export function MaskedLink(props: { href?: string; title?: string; onClick?(event: MouseEvent): void; children?: ReactNode; style?: CSSProperties; [prop: string]: any }): ReactNode;
/** size: px, or Discord's "SIZE_32". */
export function Avatar(props: { src: string; size?: number | string; status?: string | null; statusColor?: string; style?: CSSProperties; onClick?(event: MouseEvent): void; [prop: string]: any }): ReactNode;
export interface UserSummaryItemProps {
    users: readonly (User | null | undefined)[];
    /** How many there are when `users` doesn't have all of them. */
    count?: number;
    max?: number;
    size?: number;
    renderUser?(user: User, isLast: boolean, size: number): ReactNode;
    renderMoreUsers?(label: string, count: number): ReactNode;
    onClick?(event: MouseEvent): void;
    [prop: string]: any;
}
export function UserSummaryItem(props: UserSummaryItemProps): ReactNode;
export interface PopoutChildProps { "aria-expanded": boolean; onClick(event?: any): void; onKeyDown(event?: any): void; onMouseDown(event?: any): void; }
export interface PopoutRenderProps { closePopout(): void; isPositioned: boolean; position: string; nudge: number; setPopoutRef(ref: any): void; updatePosition(): void; }
export interface PopoutProps {
    /** Give the props to the element that opens it. */
    children(props: PopoutChildProps, state: { isShown: boolean; position: string }): ReactNode;
    renderPopout(props: PopoutRenderProps): ReactNode;
    /** Always opens below here. */
    position?: string;
    shouldShow?: boolean;
    spacing?: number;
    onRequestOpen?(): void;
    onRequestClose?(): void;
    [prop: string]: any;
}
export function Popout(props: PopoutProps): ReactNode;
export namespace Popout {
    const Animation: Readonly<Record<"NONE" | "TRANSLATE" | "SCALE" | "FADE", string>>;
}
export function Dialog(props: { children?: ReactNode; style?: CSSProperties; [prop: string]: any }): ReactNode;
/** A colour as a number, 0xff0000, or null when the text is empty. */
export function ColorPicker(props: { color: number | null; onChange(color: number | null): void; label?: ReactNode; suggestedColors?: readonly string[]; [prop: string]: any }): ReactNode;
/** Two buttons, as Phoenix has no slider to drag here: to the next marker, or a twentieth of the way. */
export function Slider(props: { initialValue?: number; minValue?: number; maxValue?: number; markers?: readonly number[]; stickToMarkers?: boolean; onValueChange?(value: number): void; asValueChanges?(value: number): void; onValueRender?(value: number): string; disabled?: boolean; [prop: string]: any }): ReactNode;
/** @deprecated Every colour is the one of plain icons here. */
export function useToken(token: any): { hex(): string; css(): string };
interface ScrollerProps { children?: ReactNode; style?: CSSProperties; onClick?(event: MouseEvent): void; [prop: string]: any; }
export function ScrollerNone(props: ScrollerProps): ReactNode;
export function ScrollerThin(props: ScrollerProps): ReactNode;
export function ScrollerAuto(props: ScrollerProps): ReactNode;
/** Draws its children. */
export function FocusLock(props: { children?: ReactNode; [prop: string]: any }): ReactNode;
/** @deprecated Not on Phoenix: draws nothing. */
export function RoleMemberPopout(props: any): null;
/** @deprecated Says that Cinder can't authorize an app. */
export function OAuth2AuthorizeModal(props: any): ReactNode;
/** @deprecated Not on Phoenix: `animated.div` is a plain div, Transition draws nothing. */
export const Animations: { Transition(props: any): null; readonly animated: Record<string, string>; };
/** @deprecated Not on Phoenix: draws nothing. Use a field of definePlugin that draws, renderMessageAccessory for example. */
export function createRoot(container?: any): { render(node: ReactNode): null; unmount(): void };

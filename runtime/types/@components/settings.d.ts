import type { ComponentType, CSSProperties, MouseEventHandler, ReactNode } from "react";
import type { ButtonProps } from "./Button";

export * from "@components/settings/tabs";
export { Switch } from "@components/Switch";
/** A word in a coloured box, such as "NEW". */
export function AddonBadge(props: { text: ReactNode; color: string }): ReactNode;
export interface AddonCardProps {
    name: ReactNode;
    description: ReactNode;
    enabled: boolean;
    setEnabled(enabled: boolean): void;
    disabled?: boolean;
    isNew?: boolean;
    author?: ReactNode;
    infoButton?: ReactNode;
    footer?: ReactNode;
    onMouseEnter?: MouseEventHandler;
    onMouseLeave?: MouseEventHandler;
}
export function AddonCard(props: AddonCardProps): ReactNode;
export function QuickAction(props: { Icon: ComponentType<any>; text: ReactNode; action?(): void; disabled?: boolean; style?: CSSProperties }): ReactNode;
export function QuickActionCard(props: { children?: ReactNode }): ReactNode;
export interface SpecialCardProps { title: ReactNode; subtitle?: ReactNode; description?: ReactNode; cardImage?: string; backgroundColor?: string; buttonTitle?: ReactNode; buttonOnClick?(): void; children?: ReactNode; }
export function SpecialCard(props: SpecialCardProps): ReactNode;
/** For Vencord's author. */
export function DonateButton(props: Omit<ButtonProps, "onClick" | "children">): ReactNode;

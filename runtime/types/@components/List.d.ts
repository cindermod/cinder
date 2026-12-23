import type { CSSProperties, ReactNode } from "react";

interface ListProps { children?: ReactNode; style?: CSSProperties; }
/** Its children one under the other, `<li>` or anything else, with their numbers. */
export function OrderedList(props: ListProps): ReactNode;
/** The same with bullets. */
export function UnorderedList(props: ListProps): ReactNode;

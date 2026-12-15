// Vencord: src/components/Span.tsx
import { Text } from "@components/Text";
export const Span = ({ children, ...rest }) => Text({ tag: "span", size: "sm", weight: "normal", ...rest, children });

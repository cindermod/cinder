// Vencord: src/components/Paragraph.tsx
import { Text } from "@components/Text";
export const Paragraph = ({ children, ...rest }) => Text({ tag: "p", size: "sm", weight: "normal", ...rest, children });

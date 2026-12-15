// Vencord: src/components/ErrorCard.tsx
import { Card } from "@components/Card";
export const ErrorCard = ({ children, style, ...rest }) => Card({ variant: "danger", defaultPadding: true, style, ...rest, children });

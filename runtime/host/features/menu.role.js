// Entries in the menu of a role (Vencord's dev-context). target: { roleId }.
import { menu, nav } from "./lib/menu.js";

export default menu(({ roleId }) => [nav("dev-context", roleId)]);

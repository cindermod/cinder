import { findGroupChildrenByChildId } from "@api/ContextMenu";
import { copyToClipboard } from "@utils/clipboard";
import definePlugin from "@utils/types";
import { Menu } from "@webpack/common";

export default definePlugin({
    name: "CopyReference",
    description: "Copy a channel and message ID together",
    authors: [{ name: "You", id: 0n }],
    privacy: [],
    security: [],

    contextMenus: {
        message(children, { message }) {
            if (!message?.id || !message.channel_id) return;
            const group = findGroupChildrenByChildId("copy-id", children);
            group?.push(
                <Menu.MenuItem
                    id="copy-reference"
                    label="Copy reference"
                    icon="Copy"
                    action={() => copyToClipboard(
                        message.channel_id + "/" + message.id
                    )}
                />
            );
        }
    }
});

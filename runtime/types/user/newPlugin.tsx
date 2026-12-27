import { showToast } from "@webpack/common";
import definePlugin from "@utils/types";

export default definePlugin({
    name: "NEW_PLUGIN",
    description: "Says hello when it starts.",
    authors: [{ name: "You", id: 0n }],
    start() {
        showToast("Hello from NEW_PLUGIN!");
    },
});

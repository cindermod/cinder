import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";

const settings = definePluginSettings({
    wave: {
        type: OptionType.STRING,
        description: "Replace o/ with",
        default: "👋"
    }
});

export default definePlugin({
    name: "Wave",
    description: "Wave hello with o/",
    authors: [{ name: "You", id: 0n }],
    privacy: [],
    security: [],
    settings,

    onBeforeMessageSend(_, msg) {
        msg.content = msg.content.replaceAll(
            "o/", settings.store.wave
        );
    }
});

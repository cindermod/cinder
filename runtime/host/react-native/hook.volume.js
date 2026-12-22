// How loud others can be made on this device: the sliders in a user's profile (UserProfileVoiceSettings), which end at
// 200%. The volume goes to the sound engine of this device, and nowhere else can it be heard.
//
// Discord keeps such volumes in the settings of the account too. That never gets more than its own 200%:
//   updatePendingSettings       what is about to be saved there
//   remoteAudioSettingsUpdate   what is sent to a game console the user is connected with
// and when the 200% come back from there, the louder volume of this device stays (getPendingAudioSettings).
import { choice } from "./lib/choices.js";
import { hook, ui } from "./lib/ui.js";

const MOST = 200;   // percent: where Discord's own sliders end
const SLIDERS = "modules/user_profile/native/UserProfileVoiceSettings.tsx", SLIDER = "components_native/common/VolumeSlider.tsx";
const PENDING = "modules/user_settings/voice/AudioSettingsPending.tsx", CONSOLE = "modules/game_console/GameConsoleActionCreators.tsx";
const capped = settings => settings && settings.volume > MOST ? Object.assign({}, settings, { volume: MOST }) : settings;

export default cinder => {
    const store = path => cinder.value(cinder.find(path), "default");
    const hooked = {};

    // True while this device is louder than the account may know: nothing was changed elsewhere since.
    function louder(context, userId) {
        const media = store("stores/MediaEngineStore.tsx"), saved = store("modules/user_settings/UserSettingsProtoStore.tsx");
        const { audioContextSettings: all } = saved && saved.settings || {}, there = all && (all[context === "stream" ? "stream" : "user"] || {})[userId];
        return !!there && !!media && there.volume === MOST && media.getLocalVolume(userId, context) > MOST && !!there.muted === !!media.isLocalMute(userId, context);
    }
    function hookPending(exports) {
        const update = cinder.value(exports, "updatePendingSettings"), get = cinder.value(exports, "getPendingAudioSettings");
        if (typeof update !== "function" || typeof get !== "function") return false;
        cinder.replace(exports, "updatePendingSettings", function (context, userId, settings) { return update.call(this, context, userId, capped(settings)); });
        // The store asks this for each volume that comes from the account, and leaves out those with an answer.
        cinder.replace(exports, "getPendingAudioSettings", function (context, userId) {
            const pending = get.apply(this, arguments);
            try { if (!pending && choice("calls.maxVolume") !== undefined && louder(context, userId)) return { volume: MOST }; } catch (e) { cinder.report("volume"); }
            return pending;
        });
        return true;
    }
    function hookConsole(exports) {
        const send = cinder.value(exports, "remoteAudioSettingsUpdate");
        if (typeof send !== "function") return false;
        cinder.replace(exports, "remoteAudioSettingsUpdate", function (session, userId, context, settings) { return send.call(this, session, userId, context, capped(settings)); });
        return true;
    }

    // Every slider in the tree that ends where Discord's do: VolumeSlider({ value }) or a row with maxValue: 200.
    function raise(node, most) {
        if (Array.isArray(node)) { const out = node.map(n => raise(n, most)); return out.some((n, i) => n !== node[i]) ? out : node; }
        if (!node || typeof node !== "object" || !node.props) return node;
        const { React } = ui(cinder), { maxValue, maxVolume, children } = node.props;
        if (node.type === store(SLIDER) && maxVolume === undefined) return React.cloneElement(node, { maxVolume: most });
        if (maxValue === MOST) return React.cloneElement(node, { maxValue: most });
        const inside = raise(children, most);
        return inside === children ? node : React.cloneElement(node, { children: inside });
    }
    function sliders(tree) {
        const times = choice("calls.maxVolume");
        // Never louder than the account may know without the two places above. Discord loads both at its start.
        if (times === undefined || times <= 1 || !hooked.pending || !hooked.console) return undefined;
        const out = raise(tree, MOST * times);
        return out === tree ? undefined : out;
    }

    return {
        late: true,
        several: true,
        module(exports, { path }) {
            if (path === PENDING) hooked.pending = hookPending(exports);
            else if (path === CONSOLE) hooked.console = hookConsole(exports);
            else if (path === SLIDERS) hooked.sliders = hook(cinder, exports, "default", sliders, 1);
            else return;
            if (Object.values(hooked).includes(false)) cinder.missing(); else if (hooked.pending && hooked.sliders) cinder.ready();
        },
    };
};

// Discord's own sounds while the app is open. SoundUtils makes all of them, each with a volume from 0 to 1. Only the
// ones named here follow the choice: anything else (soundboard, music, warnings, sounds Discord adds) stays. What the
// system plays for a notification isn't Discord's JavaScript at all.
import { choice, onChoice } from "./lib/choices.js";

// With or without a sound pack in front: "bit_message1", "halloween_call_ringing".
const OURS = /(^|_)(message|mention)[123]$|(^|_)(call_calling|call_ringing(_halloween)?|camera_on|camera_off|deafen|undeafen|mute|unmute|disconnect|reconnect|ptt_start|ptt_stop|stream_(started|ended|user_joined|user_left)|user_(join|leave|moved)|activity_(launch|end|user_join|user_left))$/;
// name -> where its sound's name and its volume are among the arguments
// The first two give a sound that is kept: the ringing while calling somebody is made once, at the start.
const MAKERS = { createSound: [1, 2], createSoundForPack: [0, 2], playSound: [0, 1] };

export default cinder => ({
    late: true,
    module(exports, { path }) {
        if (path !== "modules/sound_playback/SoundUtils.tsx") return;
        const names = Object.keys(MAKERS);
        if (names.some(name => typeof cinder.value(exports, name) !== "function")) return cinder.missing();
        const kept = new Map();   // the sound's name -> [the last one made, Discord's volume for it]
        const share = volume => volume * (choice("sounds.volume") ?? 100) / 100;
        for (const name of names) {
            const make = cinder.value(exports, name), [sound, volume] = MAKERS[name];
            cinder.replace(exports, name, function (...args) {
                if (!OURS.test(args[sound])) return make.apply(this, args);
                const before = args[volume] === undefined ? 1 : args[volume];
                args[volume] = share(before);
                const made = make.apply(this, args);
                if (made && name !== "playSound") kept.set(args[sound], [made, before]);
                return made;
            });
        }
        onChoice("sounds.volume", () => { for (const [made, before] of kept.values()) made.volume = share(before); });
        cinder.ready();
    },
});

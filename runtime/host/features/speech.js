// Speaking a text aloud, for a system half. A plugin calls it as the helpers of its own native code on desktop
// (VencordNative.pluginHelpers.VcNarrator), so its file is the same everywhere:
//   to it: voices() -> [{ name, voiceURI, lang, default }], as speechSynthesis.getVoices()
//          speak(text, voiceURI or null, volume, rate)      volume 0 to 1, rate 0.1 to 10, 1 is normal. After what is said now.
//          stop()                                           what is said now and what waits
const LONGEST = 1000;   // characters

export default host => ({
    onlySystem: true,
    helpers: {
        VcNarrator: {
            voices: () => host.send("voices") || [],
            speak: (text, voice, volume, rate) => host.send("speak", String(text).slice(0, LONGEST), voice ? String(voice) : null, Number(volume ?? 1), Number(rate ?? 1)) !== false,
            stop: () => host.send("stop") !== false,
        },
    },
});

// Simulations for plugin checks. A "yes" is a condition we exercise, never a device result.
// Desktop hostInfo omits features. cinder.js infers them from the functions the harness supplies.
function desktop(id, label, arch) {
    return { id, label, info: { contract: 1, platform: id, client: "phoenix", arch } };
}

// Intentionally small iOS fixtures. Assume message handling is enabled and connected on both
// clients (65c6bae6, runtime/platform/ios/README.md). React Native also models the cases in
// runtime/test/phone_{menu.message,http,toast}_test.mjs at that revision. Phoenix exercises
// the fallback without a message menu. Omitted features count as "no" in this simulation.
function ios(client, label, extra) {
    const features = { core: "yes", "message.send": "yes", ...extra };
    return { id: "ios-" + client, label, info: { contract: 1, platform: "ios", client, arch: "arm64", features } };
}

export const profiles = [
    desktop("windows", "Windows", "x64"),
    desktop("linux", "Linux", "x64"),
    desktop("macos", "macOS", "arm64"),
    ios("react-native", "iOS (React Native)", { "menu.message": "yes", "http.request": "yes", toast: "yes" }),
    ios("phoenix", "iOS (Phoenix)"),
    // A placeholder only. No Android host result to model yet.
    { id: "android", label: "Android", skip: "No result yet",
        info: { contract: 1, platform: "android", client: "react-native", arch: "arm64", features: {} } },
];

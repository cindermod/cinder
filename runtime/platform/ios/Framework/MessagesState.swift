import Foundation

/// What happens to the messages the user sends.
@objc public enum CinderMessagesState: Int, CaseIterable {
    /// Cinder is not in Discord. The app around it shows what the plugins do to a draft.
    case drafts
    /// Discord hasn't loaded the part that sends messages yet.
    case looking
    /// Messages go through the plugins.
    case active
    /// The user's switch was off when the app started, so there is no hook.
    case leftOut
    /// The app died with the hook, so this start goes without it.
    case skipped
    /// This version of Discord doesn't have what the hook needs.
    case unsupported
    /// The hook is in. No message has gone through it yet, and only that shows that Discord uses it.
    case ready

    /// What the settings say when messages stay as they are. `on` is the user's switch, `skipsLeft`
    /// how many starts after this one go without the hook too.
    func notice(on: Bool, skipsLeft: Int = 0) -> (title: String, detail: String)? {
        switch self {
        case .drafts: return nil
        case _ where !on:
            return ("Your messages stay as you write them", "Switch this on to use the plugins below.")
        case .active: return nil
        case .looking:
            return ("Waiting for Discord", "Discord hasn’t loaded its messages yet. If this stays after you have opened a chat, Cinder can’t change messages in this version of Discord.")
        case .ready:
            return ("Ready for your first message", "Cinder is in place. It knows for sure that it works once you send a message.")
        case .leftOut:
            return ("Close and reopen Discord", "Cinder was switched off when Discord started, so it can’t change your messages until the next start.")
        case .skipped:
            return ("Left out this time", "Discord closed unexpectedly while Cinder was starting or changing a message, so Cinder is leaving your messages alone. It tries again \(skipsLeft == 0 ? "the next time you open Discord" : skipsLeft == 1 ? "after one more start" : "after \(skipsLeft) more starts").")
        case .unsupported:
            return ("Your messages stay as you write them", "Cinder doesn’t work with messages in this version of Discord. Your choices are saved.")
        }
    }
}

import Foundation

/// What happens to the messages the user sends.
@objc public enum CinderMessagesState: Int, CaseIterable {
    /// Cinder is not in Discord. The app around it shows what the plugins do to a draft.
    case drafts
    /// The hook is in, but the message box has not been seen to use it yet.
    case looking
    /// Messages go through the plugins.
    case active
    /// The user's switch was off when the app started, so there is no hook.
    case leftOut
    /// The last start did not finish, so this one goes without the hook.
    case skipped
    /// Discord runs a client that Cinder has no hook in.
    case otherClient
    /// This version of Discord doesn't have what the hook needs.
    case unsupported

    /// What the settings say when messages stay as they are. `on` is the user's switch.
    func notice(on: Bool) -> (title: String, detail: String)? {
        switch self {
        case .drafts: return nil
        case _ where !on:
            return ("Your messages stay as you write them", "Switch this on to use the plugins below.")
        case .active: return nil
        case .looking:
            return ("Not confirmed yet", "Cinder knows whether it can change your messages once you have opened a chat. If this stays, it doesn’t work with this version of Discord.")
        case .leftOut:
            return ("Close and reopen Discord", "Cinder was switched off when Discord started, so it can’t change your messages until the next start.")
        case .skipped:
            return ("Left out this time", "Discord didn’t finish starting last time, so Cinder is leaving your messages alone. It tries again at a later start.")
        case .otherClient:
            return ("Your messages stay as you write them", "Cinder can’t change messages in the Discord interface that is running now. Your choices are saved.")
        case .unsupported:
            return ("Your messages stay as you write them", "Cinder doesn’t work with messages in this version of Discord. Your choices are saved.")
        }
    }
}

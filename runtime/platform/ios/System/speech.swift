import AVFoundation

/// Speaks for plugins (host/features/speech.js), with the system's voices. The app's audio session stays as it
/// is, so a call goes on as before; what is said is only heard on this phone, never in the call.
@objc(CinderSystem_speech)
final class SpeechFeature: NSObject, CinderFeature {
    private let speaker = Speaker()
    init(host: CinderFeatureHost) {}

    static func voices() -> [[String: Any]] {
        let standard = AVSpeechSynthesisVoice(language: nil)?.identifier
        return AVSpeechSynthesisVoice.speechVoices().map {
            let quality = $0.quality == .default ? "" : " (Enhanced)"
            return ["name": $0.name + quality, "voiceURI": $0.identifier, "lang": $0.language, "default": $0.identifier == standard]
        }
    }

    /// The web's rate, 1 for normal up to 10, on the system's scale from 0 to 1 with 0.5 for normal.
    static func rate(_ rate: Double) -> Float {
        let normal = Double(AVSpeechUtteranceDefaultSpeechRate), fastest = Double(AVSpeechUtteranceMaximumSpeechRate)
        return Float(rate < 1 ? normal * max(rate, 0.1) : min(normal + (rate - 1) * 0.1, fastest))
    }

    func receive(_ name: String, args: [Any]) -> Any? {
        switch name {
        case "voices": return Self.voices()
        case "speak":
            guard args.count == 4, let text = args[0] as? String, !text.isEmpty else { return false }
            let utterance = AVSpeechUtterance(string: text)
            utterance.voice = (args[1] as? String).flatMap(AVSpeechSynthesisVoice.init(identifier:)) ?? AVSpeechSynthesisVoice(language: nil)
            utterance.volume = Float(min(max(args[2] as? Double ?? 1, 0), 1))
            utterance.rate = Self.rate(args[3] as? Double ?? 1)
            DispatchQueue.main.async { [speaker] in speaker.say(utterance) }
            return true
        case "stop":
            DispatchQueue.main.async { [speaker] in speaker.stop() }
            return true
        default: return false
        }
    }
}

/// On the main thread. A class of its own, so that the header for the loader doesn't name AVFoundation.
private final class Speaker: NSObject, AVSpeechSynthesizerDelegate {
    private static let waiting = 64   // more is dropped, as on desktop
    private let synthesizer = AVSpeechSynthesizer()
    private var queue: [AVSpeechUtterance] = []
    override init() {
        super.init()
        synthesizer.usesApplicationAudioSession = true
        synthesizer.mixToTelephonyUplink = false
        synthesizer.delegate = self
    }
    func say(_ utterance: AVSpeechUtterance) {
        guard queue.count < Self.waiting else { return }
        queue.append(utterance)
        synthesizer.speak(utterance)
    }
    func stop() {
        queue = []
        synthesizer.stopSpeaking(at: .immediate)
    }
    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) { over(utterance) }
    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) { over(utterance) }
    private func over(_ utterance: AVSpeechUtterance) { DispatchQueue.main.async { [self] in queue.removeAll { $0 === utterance } } }
}

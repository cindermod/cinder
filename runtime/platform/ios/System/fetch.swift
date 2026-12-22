import Foundation

/// The plugins' own requests (Framework/Web.swift has the rules).
@objc(CinderSystem_fetch)
final class FetchFeature: NSObject, CinderFeature {
    private let host: CinderFeatureHost
    private static let largest = 16 << 20
    init(host: CinderFeatureHost) { self.host = host }

    func receive(_ name: String, args: [Any]) -> Any? {
        guard name == "start", args.count == 6, let id = args[0] as? String, let method = args[1] as? String,
              let address = args[2] as? String, let url = URL(string: address), Web.allows(url),
              let headers = args[3] as? [String: String], let body = args[4] as? String, let stay = args[5] as? Bool else { return false }
        var request = URLRequest(url: url)
        request.httpMethod = method
        for (key, value) in headers { request.setValue(value, forHTTPHeaderField: key) }
        if !["GET", "HEAD"].contains(method) { request.httpBody = Data(base64Encoded: body) }
        Web.shared.load(request, largest: Self.largest, stay: stay) { [host] answer in
            switch answer {
            case let .success((response, data)):
                let lines = response.allHeaderFields.map { "\($0.key): \($0.value)" }
                host.post("done", args: [id, response.statusCode, "", (["HTTP/1.1 \(response.statusCode)"] + lines).joined(separator: "\r\n"), data.base64EncodedString()])
            case let .failure(failure): host.post("done", args: [id, 0, Self.words(failure), "", ""])
            }
        }
        return true
    }

    /// Only what kind of error it was: its own text could hold the address.
    static func words(_ failure: Web.Failure) -> String {
        switch failure {
        case .notAllowed: return "redirected to an address that isn't https"
        case .tooLarge: return "too large"
        case .failed(let code): return "error \(code)"
        }
    }
}

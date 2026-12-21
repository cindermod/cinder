import Foundation

/// The plugins' own requests, in a session without cookies, saved logins or a cache on disk. Discord's
/// session is never used.
@objc(CinderSystem_fetch)
final class FetchFeature: NSObject, CinderFeature, URLSessionTaskDelegate {
    private let host: CinderFeatureHost
    private lazy var session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.urlCredentialStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.timeoutIntervalForRequest = 30
        return URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
    }()
    private static let largest = 16 << 20
    init(host: CinderFeatureHost) { self.host = host }

    func receive(_ name: String, args: [Any]) -> Any? {
        guard name == "start", args.count == 6, let id = args[0] as? String, let method = args[1] as? String,
              let address = args[2] as? String, let url = URL(string: address), ["https", "http"].contains(url.scheme?.lowercased()),
              let headers = args[3] as? [String: String], let body = args[4] as? String, let stay = args[5] as? Bool else { return false }
        var request = URLRequest(url: url)
        request.httpMethod = method
        for (key, value) in headers { request.setValue(value, forHTTPHeaderField: key) }
        if !["GET", "HEAD"].contains(method) { request.httpBody = Data(base64Encoded: body) }
        let task = session.dataTask(with: request) { [host] data, response, error in
            guard error == nil, let response = response as? HTTPURLResponse, let data, data.count <= Self.largest else {
                // Only what kind of error it was: the text could hold the address.
                return host.post("done", args: [id, 0, error.map { "error \(($0 as NSError).code)" } ?? "too large", "", ""])
            }
            let lines = response.allHeaderFields.map { "\($0.key): \($0.value)" }
            host.post("done", args: [id, response.statusCode, "", (["HTTP/1.1 \(response.statusCode)"] + lines).joined(separator: "\r\n"), data.base64EncodedString()])
        }
        if stay { task.taskDescription = "stay" }
        task.resume()
        return true
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(task.taskDescription == "stay" ? nil : request)
    }
}

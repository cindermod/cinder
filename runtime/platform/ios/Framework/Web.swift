import Foundation

/// Requests to the web for plugins (System/fetch.swift) and for the pictures in their elements (Pictures.swift). Never in
/// Discord's session: no cookies, no saved logins, nothing on disk. Only https, also after a redirect.
final class Web: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    enum Failure: Error, Equatable { case notAllowed, tooLarge, failed(Int) }
    typealias Answer = Result<(HTTPURLResponse, Data), Failure>
    private struct Job { let largest: Int, stay: Bool, allows: (URL) -> Bool, done: (Answer) -> Void; var data = Data(), failure: Failure? }

    static let shared = Web()
    private let configuration: URLSessionConfiguration
    private lazy var session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
    private let lock = NSLock()
    private var jobs: [Int: Job] = [:]

    /// protocols: for tests, to answer without a network.
    init(protocols: [AnyClass]? = nil) {
        configuration = .ephemeral
        configuration.httpCookieStorage = nil
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.httpShouldSetCookies = false
        configuration.timeoutIntervalForRequest = 30
        configuration.timeoutIntervalForResource = 120
        if let protocols { configuration.protocolClasses = protocols }
        super.init()
    }

    /// An https address with a host, and without a login in it.
    static func allows(_ url: URL) -> Bool {
        url.scheme?.lowercased() == "https" && !(url.host ?? "").isEmpty && url.user == nil && url.password == nil
    }

    /// stay: a redirect is the answer. allows: is asked for every address, also after a redirect.
    func load(_ request: URLRequest, largest: Int, stay: Bool = false, allows: @escaping (URL) -> Bool = Web.allows, done: @escaping (Answer) -> Void) {
        guard let url = request.url, Self.allows(url), allows(url) else { return done(.failure(.notAllowed)) }
        lock.lock()
        let task = session.dataTask(with: request)
        jobs[task.taskIdentifier] = Job(largest: largest, stay: stay, allows: allows, done: done)
        lock.unlock()
        task.resume()
    }

    private func fail(_ task: URLSessionTask, _ failure: Failure) {
        lock.withLock { jobs[task.taskIdentifier]?.failure = failure }
        task.cancel()
    }

    /// What another host may see of a request that was meant for the first one. A key can be in any other header.
    private static let harmless: Set<String> = ["accept", "accept-language", "content-type", "content-length", "user-agent"]

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        guard let job = lock.withLock({ jobs[task.taskIdentifier] }), !job.stay else { return completionHandler(nil) }
        guard let url = request.url, Self.allows(url), job.allows(url) else {
            fail(task, .notAllowed)
            return completionHandler(nil)
        }
        var next = request
        if url.host?.lowercased() != response.url?.host?.lowercased() || url.port != response.url?.port {
            for name in (next.allHTTPHeaderFields ?? [:]).keys where !Self.harmless.contains(name.lowercased()) { next.setValue(nil, forHTTPHeaderField: name) }
        }
        completionHandler(next)
    }

    func urlSession(_ session: URLSession, dataTask task: URLSessionDataTask, didReceive response: URLResponse, completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        if let job = lock.withLock({ jobs[task.taskIdentifier] }), response.expectedContentLength > Int64(job.largest) { fail(task, .tooLarge) }
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask task: URLSessionDataTask, didReceive data: Data) {
        let tooLarge = lock.withLock { () -> Bool in
            let id = task.taskIdentifier
            guard jobs[id] != nil, jobs[id]!.failure == nil else { return false }
            if jobs[id]!.data.count + data.count > jobs[id]!.largest { return true }
            jobs[id]!.data.append(data)
            return false
        }
        if tooLarge { fail(task, .tooLarge) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let job = lock.withLock({ jobs.removeValue(forKey: task.taskIdentifier) }) else { return }
        if let failure = job.failure { return job.done(.failure(failure)) }
        guard error == nil, let response = task.response as? HTTPURLResponse else { return job.done(.failure(.failed((error as NSError?)?.code ?? 0))) }
        job.done(.success((response, job.data)))
    }
}

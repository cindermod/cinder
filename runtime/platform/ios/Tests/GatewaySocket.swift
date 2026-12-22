import Foundation
import Network

/// A gateway on this machine, and a client that reads it the way Phoenix's Swift host does.
@objc(GatewaySocket) public final class GatewaySocket: NSObject {
    private let queue = DispatchQueue(label: "gateway"), listener: NWListener
    private var peer: NWConnection?, waiting: [(Data, Bool)] = []
    private let lock = NSLock()
    private var got: [Data] = [], ended = false
    private var task: URLSessionWebSocketTask?

    @objc public override init() {
        let options = NWProtocolWebSocket.Options(), parameters = NWParameters.tcp
        options.maximumMessageSize = 1 << 27
        parameters.defaultProtocolStack.applicationProtocols.insert(options, at: 0)
        parameters.requiredInterfaceType = .loopback
        listener = try! NWListener(using: parameters)
        super.init()
        let ready = DispatchSemaphore(value: 0)
        listener.stateUpdateHandler = { if case .ready = $0 { ready.signal() } }
        listener.newConnectionHandler = { [self] connection in
            peer = connection
            connection.start(queue: queue)
            waiting.forEach { write($0.0, $0.1) }
            waiting = []
        }
        listener.start(queue: queue)
        _ = ready.wait(timeout: .now() + 10)
    }
    private func write(_ data: Data, _ text: Bool) {
        let kind = NWProtocolWebSocket.Metadata(opcode: text ? .text : .binary)
        peer?.send(content: data, contentContext: .init(identifier: "m", metadata: [kind]), isComplete: true, completion: .idempotent)
    }

    @objc public func send(_ data: Data, text: Bool) {
        queue.async { [self] in if peer == nil { waiting.append((data, text)) } else { write(data, text) } }
    }
    @objc public func end() { queue.async { [self] in peer?.forceCancel(); listener.cancel() } }

    /// What the client was given, and whether its connection is over.
    @objc public var received: [Data] { lock.withLock { got } }
    @objc public var isOver: Bool { lock.withLock { ended } }

    @objc public func open(_ session: URLSession, query: String) {
        let task = session.webSocketTask(with: URLRequest(url: URL(string: "ws://localhost:\(listener.port!.rawValue)/?\(query)")!))
        task.maximumMessageSize = 1 << 27
        self.task = task
        next(task)
        task.resume()
    }
    private func next(_ task: URLSessionWebSocketTask) {
        task.receive { [self] result in
            switch result {
            case .success(.data(let data)): lock.withLock { got.append(data) }
            case .success(.string(let text)): lock.withLock { got.append(Data(text.utf8)) }
            default: return lock.withLock { ended = true }
            }
            next(task)
        }
    }
}

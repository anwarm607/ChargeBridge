import Foundation
import Network

/// Minimal MQTT 3.1.1 client (QoS 0 only): CONNECT, SUBSCRIBE, PUBLISH, PINGREQ. Enough for the verified
/// EVerest `everest_api/...` topics on the local broker; no third-party dependency.
final class MQTTClient {
    var onMessage: ((String, Data) -> Void)?
    var onState: ((Bool) -> Void)?

    private let host: String
    private let port: UInt16
    private let queue = DispatchQueue(label: "mqtt")
    private var conn: NWConnection?
    private var buffer = Data()
    private var topics: [String] = []
    private var pingTimer: DispatchSourceTimer?
    private(set) var connected = false
    private var stopped = false

    init(host: String, port: UInt16) { self.host = host; self.port = port }

    func subscribe(_ t: [String]) { topics = t }

    func start() {
        stopped = false
        connect()
    }

    private func connect() {
        guard !stopped else { return }
        let c = NWConnection(host: NWEndpoint.Host(host), port: NWEndpoint.Port(rawValue: port)!, using: .tcp)
        conn = c
        buffer = Data()
        c.stateUpdateHandler = { [weak self] st in
            guard let self = self else { return }
            switch st {
            case .ready:
                self.send(self.connectPacket())
                self.receive()
            case .failed, .cancelled:
                self.dropped()
            default: break
            }
        }
        c.start(queue: queue)
    }

    private func dropped() {
        pingTimer?.cancel(); pingTimer = nil
        conn?.cancel(); conn = nil
        if connected { connected = false; onState?(false) }
        guard !stopped else { return }
        queue.asyncAfter(deadline: .now() + 2) { [weak self] in self?.connect() }
    }

    private func receive() {
        conn?.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, isDone, err in
            guard let self = self else { return }
            if let d = data, !d.isEmpty { self.buffer.append(d); self.parse() }
            if isDone || err != nil { self.dropped(); return }
            self.receive()
        }
    }

    private func parse() {
        while buffer.count >= 2 {
            let b = [UInt8](buffer)
            var mult = 1, len = 0, i = 1
            var more = true
            while more {
                guard i < b.count else { return }
                let enc = Int(b[i]); len += (enc & 127) * mult; mult *= 128; i += 1
                more = (enc & 128) != 0
                if mult > 128 * 128 * 128 * 128 { dropped(); return }
            }
            guard b.count >= i + len else { return }
            let type = b[0] >> 4
            let body = Array(b[i ..< i + len])
            buffer.removeFirst(i + len)
            switch type {
            case 2: // CONNACK
                if body.count >= 2, body[1] == 0 {
                    connected = true
                    onState?(true)
                    if !topics.isEmpty { send(subscribePacket()) }
                    startPing()
                } else { dropped() }
            case 3: // PUBLISH
                guard body.count >= 2 else { continue }
                let tl = Int(body[0]) << 8 | Int(body[1])
                guard body.count >= 2 + tl else { continue }
                let topic = String(decoding: body[2 ..< 2 + tl], as: UTF8.self)
                var off = 2 + tl
                if (b[0] >> 1) & 3 > 0 { off += 2 } // packet id (QoS > 0 is never requested)
                onMessage?(topic, Data(body[min(off, body.count)...]))
            default: break // SUBACK, PINGRESP ignored
            }
        }
    }

    private func startPing() {
        pingTimer?.cancel()
        let t = DispatchSource.makeTimerSource(queue: queue)
        t.schedule(deadline: .now() + 15, repeating: 15)
        t.setEventHandler { [weak self] in self?.send(Data([0xC0, 0x00])) }
        t.resume()
        pingTimer = t
    }

    func publish(_ topic: String, _ payload: Data) {
        queue.async { [weak self] in
            guard let self = self, self.connected else { return }
            var body = Data()
            let t = Array(topic.utf8)
            body.append(UInt8(t.count >> 8)); body.append(UInt8(t.count & 255)); body.append(contentsOf: t)
            body.append(payload)
            var p = Data([0x30]); p.append(MQTTClient.remaining(body.count)); p.append(body)
            self.send(p)
        }
    }

    private func send(_ d: Data) { conn?.send(content: d, completion: .contentProcessed { _ in }) }

    private static func remaining(_ n: Int) -> Data {
        var x = n, out = Data()
        repeat { var e = UInt8(x % 128); x /= 128; if x > 0 { e |= 128 }; out.append(e) } while x > 0
        return out
    }

    private func connectPacket() -> Data {
        var body = Data([0x00, 0x04, 0x4D, 0x51, 0x54, 0x54, 0x04, 0x02, 0x00, 0x1E]) // MQTT, v3.1.1, clean session, keepalive 30s
        let id = Array("cb-gateway-\(UInt32.random(in: 0 ... UInt32.max))".utf8)
        body.append(UInt8(id.count >> 8)); body.append(UInt8(id.count & 255)); body.append(contentsOf: id)
        var p = Data([0x10]); p.append(MQTTClient.remaining(body.count)); p.append(body)
        return p
    }

    private func subscribePacket() -> Data {
        var body = Data([0x00, 0x01]) // packet id
        for t in topics {
            let u = Array(t.utf8)
            body.append(UInt8(u.count >> 8)); body.append(UInt8(u.count & 255)); body.append(contentsOf: u); body.append(0)
        }
        var p = Data([0x82]); p.append(MQTTClient.remaining(body.count)); p.append(body)
        return p
    }
}

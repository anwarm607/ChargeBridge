import CoreBluetooth
import Foundation

// ChargeBridge local gateway: a macOS BLE peripheral (CoreBluetooth) that represents the charger and bridges to
// the EVerest local MQTT API. EVerest is the only charging controller; this process holds no charging logic.
// Protocol: see docs/BLE-PROTOCOL.md.

// MARK: configuration
let env = ProcessInfo.processInfo.environment
let CHARGER_ID = env["CB_CHARGER_ID"] ?? "cp001"
let TOKEN = env["CB_ID_TOKEN"] ?? "CB000001"
let MQTT_HOST = env["CB_MQTT_HOST"] ?? "127.0.0.1"
let MQTT_PORT = UInt16(env["CB_MQTT_PORT"] ?? "1883") ?? 1883
let PROTOCOL_VERSION = 1
let GATEWAY_VERSION = "0.5.0"
let INSTANCE_ID = UUID().uuidString.lowercased() // changes on every gateway start; NOT a stable or authenticated identity

let SERVICE_UUID = CBUUID(string: "6E5A0001-5C1B-4B7E-9D2A-0CB1D6E0F001")
let IDENTITY_UUID = CBUUID(string: "6E5A0002-5C1B-4B7E-9D2A-0CB1D6E0F001")
let COMMAND_UUID = CBUUID(string: "6E5A0003-5C1B-4B7E-9D2A-0CB1D6E0F001")
let RESPONSE_UUID = CBUUID(string: "6E5A0004-5C1B-4B7E-9D2A-0CB1D6E0F001")
let STATUS_UUID = CBUUID(string: "6E5A0005-5C1B-4B7E-9D2A-0CB1D6E0F001")

// Verified EVerest MQTT topics (docs/M2-report.md section 10).
let T_SESSION = "everest_api/evse_manager_1/var/session_info"
let T_POWER = "everest_api/evse_manager_1/var/powermeter"
let T_OCPP = "everest_api/ocpp/var/connection_status"
let T_TOKEN = "everest_api/dummy_token_provider/cmd/provide"
let T_STOP = "everest_api/evse_manager_1/cmd/stop_charging"

func log(_ s: String) {
    let f = DateFormatter(); f.dateFormat = "HH:mm:ss.SSS"
    print("\(f.string(from: Date())) \(s)")
    fflush(stdout)
}

func json(_ o: Any) -> Data { (try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys])) ?? Data("{}".utf8) }

// MARK: charger state (read from EVerest, never simulated)
struct EverestState {
    var state = "unknown"
    var energyWh: Double = 0
    var powerW: Double = 0
    var durationS: Int = 0
    var sessionInfoAt: Date? = nil
    var meterPowerW: Double? = nil
    var ocpp = "unknown"
    var mqttUp = false
}

final class Gateway: NSObject, CBPeripheralManagerDelegate {
    private var pm: CBPeripheralManager!
    private let mqtt = MQTTClient(host: MQTT_HOST, port: MQTT_PORT)
    private var ev = EverestState()
    private var localSessionId: String? = nil
    private var localSessionStartedAt: Date? = nil
    private var identityChar: CBMutableCharacteristic!
    private var commandChar: CBMutableCharacteristic!
    private var responseChar: CBMutableCharacteristic!
    private var statusChar: CBMutableCharacteristic!
    private var subscribers: [CBCharacteristic: Set<UUID>] = [:]
    private var centralsById: [UUID: CBCentral] = [:]
    private var rx = Data() // reassembly buffer for the command characteristic
    private var outQueue: [(CBMutableCharacteristic, Data)] = []
    private var lastStatusSent = ""
    private var lastNotify = Date.distantPast
    private var pending: [String: Date] = [:] // in-flight command ids (duplicate protection within this process only)
    private let sessionOpenStates: Set<String> = ["Preparing", "WaitingForEnergy", "Charging", "ChargingPausedEV"]

    func start() {
        mqtt.subscribe([T_SESSION, T_POWER, T_OCPP])
        mqtt.onState = { [weak self] up in DispatchQueue.main.async { self?.ev.mqttUp = up; log("MQTT \(up ? "connected" : "disconnected") \(MQTT_HOST):\(MQTT_PORT)"); self?.pushStatus(force: true) } }
        mqtt.onMessage = { [weak self] topic, data in DispatchQueue.main.async { self?.onMqtt(topic, data) } }
        mqtt.start()
        pm = CBPeripheralManager(delegate: self, queue: DispatchQueue.main)
        Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in self?.pushStatus(force: true) }
    }

    // MARK: MQTT in
    private func onMqtt(_ topic: String, _ data: Data) {
        switch topic {
        case T_SESSION:
            guard let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
            let old = ev.state
            ev.state = o["state"] as? String ?? "unknown"
            ev.energyWh = (o["charged_energy_wh"] as? NSNumber)?.doubleValue ?? 0
            ev.powerW = (o["latest_total_w"] as? NSNumber)?.doubleValue ?? 0
            ev.durationS = (o["charging_duration_s"] as? NSNumber)?.intValue ?? 0
            ev.sessionInfoAt = Date()
            if old != ev.state {
                log("EVerest state \(old) -> \(ev.state) (\(Int(ev.energyWh)) Wh, \(Int(ev.powerW)) W)")
                if ev.state == "Preparing" || (sessionOpenStates.contains(ev.state) && localSessionId == nil) {
                    if localSessionId == nil || old == "AuthRequired" || old == "Unplugged" {
                        localSessionId = "L-\(Int(Date().timeIntervalSince1970))-\(String(format: "%04x", UInt16.random(in: 0 ... 65535)))"
                        localSessionStartedAt = Date().addingTimeInterval(-Double(ev.durationS))
                        log("local session id \(localSessionId!) (local correlation id, NOT an OCPP transaction id)")
                    }
                }
                if ev.state == "Unplugged" || ev.state == "AuthRequired" { localSessionId = nil; localSessionStartedAt = nil }
                pushStatus(force: true)
            }
        case T_POWER:
            if let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let p = o["power_W"] as? [String: Any] {
                ev.meterPowerW = (p["total"] as? NSNumber)?.doubleValue
            }
        case T_OCPP:
            let s = String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
            if s != ev.ocpp { ev.ocpp = s; log("OCPP link: \(s)"); pushStatus(force: true) }
        default: break
        }
    }

    // MARK: snapshots
    private func phase() -> String {
        if !ev.mqttUp { return "gateway_offline" }
        switch ev.state {
        case "Unplugged": return "available"
        case "AuthRequired": return "ready"
        case "Preparing", "WaitingForEnergy": return "starting"
        case "Charging": return "charging"
        case "ChargingPausedEV": return "paused"
        case "FinishedEVSE", "FinishedEV", "ChargingPausedEVSE": return "ended"
        case "Faulted", "Disabled": return "faulted"
        default: return "unknown"
        }
    }

    private func snapshot() -> [String: Any] {
        let age = ev.sessionInfoAt.map { Int(Date().timeIntervalSince($0) * 1000) }
        let current = ["Preparing", "WaitingForEnergy", "Charging", "ChargingPausedEV", "FinishedEVSE", "FinishedEV", "ChargingPausedEVSE"].contains(ev.state)
        var s: [String: Any] = [
            "v": PROTOCOL_VERSION, "chargerId": CHARGER_ID, "t": Int(Date().timeIntervalSince1970 * 1000),
            "phase": phase(), "evState": ev.state, "ocpp": ev.ocpp, "mqtt": ev.mqttUp,
            "energyWh": ev.energyWh, "powerW": ev.powerW, "durationS": ev.durationS,
            "energyScope": current ? "current" : "previous", // before a new session starts EVerest still reports the previous session
            "sessionOpen": sessionOpenStates.contains(ev.state),
        ]
        if let a = age { s["ageMs"] = a }
        if let id = localSessionId { s["localSessionId"] = id }
        if let st = localSessionStartedAt { s["localSessionStartedAt"] = Int(st.timeIntervalSince1970 * 1000) }
        return s
    }

    private func pushStatus(force: Bool) {
        guard pm?.state == .poweredOn else { return }
        var snap = snapshot(); snap.removeValue(forKey: "t")
        let sig = String(data: json(snap), encoding: .utf8) ?? ""
        let changed = sig != lastStatusSent
        guard changed || (force && Date().timeIntervalSince(lastNotify) > 1.9) else { return }
        lastStatusSent = sig; lastNotify = Date()
        notify(statusChar, frame(json(snapshot())))
    }

    private func identity() -> Data {
        json(["v": PROTOCOL_VERSION, "protocol": PROTOCOL_VERSION, "chargerId": CHARGER_ID, "evseId": 1,
              "name": "ChargeBridge \(CHARGER_ID) (macOS gateway)", "gateway": GATEWAY_VERSION, "instance": INSTANCE_ID,
              "auth": "none (POC: no BLE pairing, no device authentication)"])
    }

    // MARK: framing: [u16 big-endian length][payload], split over as many chunks as the link needs
    private func frame(_ d: Data) -> Data {
        var f = Data([UInt8(d.count >> 8), UInt8(d.count & 255)]); f.append(d); return f
    }

    private func notify(_ ch: CBMutableCharacteristic, _ framed: Data) {
        let subs = subscribers[ch] ?? []
        guard !subs.isEmpty else { return }
        let mtu = subs.compactMap { centralsById[$0]?.maximumUpdateValueLength }.min() ?? 20
        var off = 0
        while off < framed.count {
            let end = min(framed.count, off + max(20, mtu))
            outQueue.append((ch, framed.subdata(in: off ..< end)))
            off = end
        }
        flush()
    }

    private func flush() {
        while let (ch, chunk) = outQueue.first {
            if pm.updateValue(chunk, for: ch, onSubscribedCentrals: nil) { outQueue.removeFirst() } else { return }
        }
    }

    func peripheralManagerIsReady(toUpdateSubscribers peripheral: CBPeripheralManager) { flush() }

    // MARK: commands
    private func respond(_ id: String, _ cmd: String, ok: Bool, error: String? = nil, detail: String? = nil, data: [String: Any]? = nil) {
        var r: [String: Any] = ["v": PROTOCOL_VERSION, "id": id, "cmd": cmd, "ok": ok]
        if let e = error { r["error"] = e }
        if let d = detail { r["detail"] = d }
        if let d = data { r["data"] = d }
        log("-> \(cmd) \(id.prefix(8)) \(ok ? "ok" : "ERROR \(error ?? "")") \(detail ?? "")")
        notify(responseChar, frame(json(r)))
    }

    private func handle(_ raw: Data) {
        guard let o = try? JSONSerialization.jsonObject(with: raw) as? [String: Any], let id = o["id"] as? String, let cmd = o["cmd"] as? String, (o["v"] as? Int) == PROTOCOL_VERSION else {
            log("<- invalid command frame (\(raw.count) bytes)")
            respond("", "UNKNOWN", ok: false, error: "INVALID_REQUEST", detail: "expected {v:1,id,cmd}")
            return
        }
        log("<- \(cmd) \(id.prefix(8))")
        switch cmd {
        case "GET_DEVICE_INFO":
            respond(id, cmd, ok: true, data: (try? JSONSerialization.jsonObject(with: identity())) as? [String: Any])
        case "GET_STATUS":
            respond(id, cmd, ok: true, data: snapshot())
        case "GET_ACTIVE_SESSION":
            var d = snapshot()
            d["active"] = sessionOpenStates.contains(ev.state)
            respond(id, cmd, ok: true, data: d)
        case "START_CHARGING": startCharging(id, o["token"] as? String)
        case "STOP_CHARGING": stopCharging(id)
        default: respond(id, cmd, ok: false, error: "UNSUPPORTED_COMMAND")
        }
    }

    /// START_CHARGING = present the token to EVerest's token provider (verified operation). EVerest decides.
    /// The result is derived from EVerest's own state afterwards; the BLE write itself proves nothing.
    private func startCharging(_ id: String, _ requested: String?) {
        guard ev.mqttUp else { return respond(id, "START_CHARGING", ok: false, error: "CHARGER_UNAVAILABLE", detail: "gateway has no MQTT link to EVerest") }
        if let t = pending["START"], Date().timeIntervalSince(t) < 12 { return respond(id, "START_CHARGING", ok: false, error: "COMMAND_IN_PROGRESS", detail: "a start is already being processed") }
        if sessionOpenStates.contains(ev.state) { return respond(id, "START_CHARGING", ok: false, error: "ALREADY_ACTIVE", detail: "EVerest state is \(ev.state)") }
        guard ev.state == "AuthRequired" else { return respond(id, "START_CHARGING", ok: false, error: "NO_EV_READY", detail: "EVerest state is \(ev.state); the EV must be connected and awaiting authorization") }
        let token = requested ?? TOKEN
        guard token.range(of: "^[0-9A-Fa-f]{8}([0-9A-Fa-f]{6})?$", options: .regularExpression) != nil else { return respond(id, "START_CHARGING", ok: false, error: "INVALID_TOKEN", detail: "token must be 8 or 14 hex characters") }
        pending["START"] = Date()
        let payload = json(["id_token": ["value": token.uppercased(), "type": "ISO14443"], "authorization_type": "RFID", "connectors": [1]])
        log("MQTT publish \(T_TOKEN) token=\(token.uppercased())")
        mqtt.publish(T_TOKEN, payload)
        // Evidence loop: EVerest leaves AuthRequired only if it accepts the token.
        var tries = 0
        Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] timer in
            guard let self = self else { timer.invalidate(); return }
            tries += 1
            if self.ev.state != "AuthRequired" {
                timer.invalidate(); self.pending["START"] = nil
                self.respond(id, "START_CHARGING", ok: true, detail: "authorized by EVerest (state \(self.ev.state)); charging is reported by status once EVerest reports Charging", data: ["authorization": "accepted", "evState": self.ev.state, "localSessionId": self.localSessionId ?? NSNull()])
            } else if tries >= 14 {
                timer.invalidate(); self.pending["START"] = nil
                self.respond(id, "START_CHARGING", ok: false, error: "NOT_AUTHORIZED", detail: "EVerest did not accept the token within 7 s (state still AuthRequired). Not on the local list or cache, or the EV is not ready.")
            }
        }
    }

    private func stopCharging(_ id: String) {
        guard ev.mqttUp else { return respond(id, "STOP_CHARGING", ok: false, error: "CHARGER_UNAVAILABLE") }
        guard sessionOpenStates.contains(ev.state) else { return respond(id, "STOP_CHARGING", ok: false, error: "NO_ACTIVE_SESSION", detail: "EVerest state is \(ev.state)") }
        if let t = pending["STOP"], Date().timeIntervalSince(t) < 12 { return respond(id, "STOP_CHARGING", ok: false, error: "COMMAND_IN_PROGRESS") }
        pending["STOP"] = Date()
        log("MQTT publish \(T_STOP)")
        mqtt.publish(T_STOP, Data())
        var tries = 0
        Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] timer in
            guard let self = self else { timer.invalidate(); return }
            tries += 1
            if !self.sessionOpenStates.contains(self.ev.state) {
                timer.invalidate(); self.pending["STOP"] = nil
                self.respond(id, "STOP_CHARGING", ok: true, detail: "EVerest state \(self.ev.state)", data: ["evState": self.ev.state, "energyWh": self.ev.energyWh])
            } else if tries >= 16 {
                timer.invalidate(); self.pending["STOP"] = nil
                self.respond(id, "STOP_CHARGING", ok: false, error: "NOT_CONFIRMED", detail: "EVerest still reports \(self.ev.state) after 8 s")
            }
        }
    }

    // MARK: CBPeripheralManagerDelegate
    func peripheralManagerDidUpdateState(_ p: CBPeripheralManager) {
        log("peripheral manager state: \(p.state.rawValue) (\(describe(p.state))) authorization: \(CBManager.authorization.rawValue)")
        guard p.state == .poweredOn else { return }
        identityChar = CBMutableCharacteristic(type: IDENTITY_UUID, properties: [.read], value: nil, permissions: [.readable])
        commandChar = CBMutableCharacteristic(type: COMMAND_UUID, properties: [.write], value: nil, permissions: [.writeable])
        responseChar = CBMutableCharacteristic(type: RESPONSE_UUID, properties: [.notify], value: nil, permissions: [.readable])
        statusChar = CBMutableCharacteristic(type: STATUS_UUID, properties: [.read, .notify], value: nil, permissions: [.readable])
        let svc = CBMutableService(type: SERVICE_UUID, primary: true)
        svc.characteristics = [identityChar, commandChar, responseChar, statusChar]
        p.add(svc)
    }

    func peripheralManager(_ p: CBPeripheralManager, didAdd service: CBService, error: Error?) {
        if let e = error { log("add service failed: \(e)"); return }
        log("service added \(service.uuid.uuidString); advertising")
        p.startAdvertising([CBAdvertisementDataServiceUUIDsKey: [SERVICE_UUID], CBAdvertisementDataLocalNameKey: "CB-\(CHARGER_ID)"])
    }

    func peripheralManagerDidStartAdvertising(_ p: CBPeripheralManager, error: Error?) {
        log(error == nil ? "advertising started (service \(SERVICE_UUID.uuidString), name CB-\(CHARGER_ID))" : "advertising failed: \(error!)")
    }

    func peripheralManager(_ p: CBPeripheralManager, central: CBCentral, didSubscribeTo ch: CBCharacteristic) {
        centralsById[central.identifier] = central
        subscribers[ch, default: []].insert(central.identifier)
        log("central \(central.identifier.uuidString.prefix(8)) subscribed to \(ch.uuid.uuidString.suffix(12)) (max update \(central.maximumUpdateValueLength) bytes)")
        if ch.uuid == STATUS_UUID { DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { self.pushStatus(force: false); self.notify(self.statusChar, self.frame(json(self.snapshot()))) } }
    }

    func peripheralManager(_ p: CBPeripheralManager, central: CBCentral, didUnsubscribeFrom ch: CBCharacteristic) {
        subscribers[ch]?.remove(central.identifier)
        log("central \(central.identifier.uuidString.prefix(8)) unsubscribed from \(ch.uuid.uuidString.suffix(12)); EVerest keeps its state (charging is not affected)")
    }

    func peripheralManager(_ p: CBPeripheralManager, didReceiveRead req: CBATTRequest) {
        let value: Data
        switch req.characteristic.uuid {
        case IDENTITY_UUID: value = identity()
        case STATUS_UUID: value = json(snapshot())
        default: return p.respond(to: req, withResult: .readNotPermitted)
        }
        guard req.offset <= value.count else { return p.respond(to: req, withResult: .invalidOffset) }
        req.value = value.subdata(in: req.offset ..< value.count)
        p.respond(to: req, withResult: .success)
        log("read \(req.characteristic.uuid.uuidString.suffix(12)) offset \(req.offset) -> \(req.value!.count) bytes")
    }

    func peripheralManager(_ p: CBPeripheralManager, didReceiveWrite requests: [CBATTRequest]) {
        for r in requests where r.characteristic.uuid == COMMAND_UUID {
            if let v = r.value { rx.append(v) }
            log("write command chunk \(r.value?.count ?? 0) bytes (buffered \(rx.count))")
        }
        if let first = requests.first { p.respond(to: first, withResult: .success) }
        // Reassemble complete frames.
        while rx.count >= 2 {
            let len = Int(rx[rx.startIndex]) << 8 | Int(rx[rx.startIndex + 1])
            if len == 0 || len > 4096 { rx.removeAll(); break }
            guard rx.count >= 2 + len else { break }
            let body = rx.subdata(in: rx.startIndex + 2 ..< rx.startIndex + 2 + len)
            rx = Data(rx.dropFirst(2 + len))
            handle(body)
        }
    }

    private func describe(_ s: CBManagerState) -> String {
        ["unknown", "resetting", "unsupported", "unauthorized", "poweredOff", "poweredOn"][s.rawValue]
    }
}

log("ChargeBridge gateway \(GATEWAY_VERSION) starting: charger \(CHARGER_ID), token \(TOKEN), MQTT \(MQTT_HOST):\(MQTT_PORT)")
let gateway = Gateway()
gateway.start()
RunLoop.main.run()

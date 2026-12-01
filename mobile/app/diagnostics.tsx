import { useFocusEffect } from "expo-router";
import { useCallback } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { ago, clockTime, shortId, stateInfo, type Tone } from "../src/logic";
import { API_BASE } from "../src/config";
import { useStore } from "../src/store";
import { transport } from "../src/transport/cloud";
import { Banner, Card, Pill, Row } from "../src/ui/components";
import { useNow } from "../src/ui/hooks";
import { c, s } from "../src/ui/theme";

const WS_TONE: Record<string, Tone> = {
  connected: "ok",
  connecting: "warn",
  reconnecting: "warn",
  idle: "neutral",
};

export default function DiagnosticsScreen() {
  const now = useNow(1000);
  const {
    backend,
    ble,
    ws,
    charger,
    session,
    diagnostics,
    transactions,
    log,
    refreshDiagnostics,
    refreshHistory,
  } = useStore();

  useFocusEffect(
    useCallback(() => {
      void refreshDiagnostics();
      void refreshHistory();
      const t = setInterval(() => {
        void refreshDiagnostics();
        void refreshHistory();
      }, 5000);
      return () => clearInterval(t);
    }, [refreshDiagnostics, refreshHistory]),
  );

  const warnings = diagnostics?.warnings ?? session?.warnings ?? [];
  const orphans = diagnostics?.history.orphanedTransactions ?? [];

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Card title="Connectivity">
        <Row
          label="Backend"
          value={
            backend.reachable === null
              ? "checking"
              : backend.reachable
                ? "reachable"
                : "unreachable"
          }
          tone={
            backend.reachable
              ? "ok"
              : backend.reachable === false
                ? "bad"
                : "neutral"
          }
        />
        <Row label="Backend URL" value={API_BASE} />
        <Row label="Last successful read" value={ago(backend.lastOkAt, now)} />
        <Row
          label="WebSocket"
          value={`${ws.state}${ws.attempt > 0 ? ` (attempt ${ws.attempt})` : ""}`}
          tone={WS_TONE[ws.state]}
        />
        <Row label="Last WS message" value={ago(ws.lastMessageAt, now)} />
        <Row
          label="CitrineOS API"
          value={
            diagnostics
              ? diagnostics.citrineos.apiReachable
                ? "reachable"
                : "unreachable"
              : "—"
          }
          tone={
            diagnostics
              ? diagnostics.citrineos.apiReachable
                ? "ok"
                : "bad"
              : undefined
          }
        />
        <Row
          label="CitrineOS data"
          value={
            diagnostics
              ? diagnostics.citrineos.dataLayerReachable
                ? "reachable"
                : "unreachable"
              : "—"
          }
          tone={
            diagnostics
              ? diagnostics.citrineos.dataLayerReachable
                ? "ok"
                : "bad"
              : undefined
          }
        />
        <Row
          label="Charger (per CitrineOS)"
          value={
            charger
              ? `${charger.freshness.connectivity}, heard ${ago(charger.freshness.lastOcppMessageAt, now)}`
              : "—"
          }
          tone={
            charger
              ? charger.freshness.connectivity === "online"
                ? "ok"
                : "warn"
              : undefined
          }
        />
      </Card>

      <Card title="Bluetooth (local)">
        <Row label="Adapter" value={ble.adapter} />
        <Row label="Link" value={`${ble.phase}${ble.reconnectAttempt > 0 ? ` (reconnect attempt ${ble.reconnectAttempt})` : ""}`} tone={ble.phase === "connected" ? "ok" : ble.phase === "error" ? "bad" : "neutral"} />
        <Row label="Peripheral id" value={ble.device?.id ?? "—"} />
        <Row label="Advertised name" value={ble.device?.name ?? "—"} />
        <Row label="Verified identity" value={ble.verified ? `${ble.identity?.chargerId} / protocol v${ble.identity?.protocol}` : "not verified"} tone={ble.verified ? "ok" : "warn"} />
        <Row label="Gateway instance" value={ble.identity ? ble.identity.instance.slice(0, 8) : "—"} />
        <Row label="MTU" value={ble.mtu ? String(ble.mtu) : "—"} />
        <Row label="Last status" value={ago(ble.snapshotAt, now)} />
        <Row label="Last command" value={ble.lastCommand ? `${ble.lastCommand.cmd}: ${ble.lastCommand.ok ? "ok" : (ble.lastCommand.error ?? "error")}` : "—"} />
        <Text style={styles.small}>
          The peripheral id is whatever Android exposes (often the BLE address, which can be randomized). It is not a stable charger identity. The charger id is only an identity check after connecting, not device authentication. The BLE link is not paired or encrypted in this POC.
        </Text>
      </Card>

      <Card title="Charger and session">
        <Row
          label="Charger"
          value={
            charger ? `${charger.chargerId} / EVSE ${charger.evseId}` : "—"
          }
        />
        <Row label="OCPP protocol" value={charger?.protocol ?? "—"} />
        <Row
          label="Session state"
          value={session ? `${stateInfo(session.state).label}` : "—"}
        />
        <Row label="State reason" value={session?.stateReason ?? "—"} />
        <Row
          label="OCPP transaction"
          value={shortId(session?.session?.transactionId) ?? "none"}
        />
        <Row label="Data source" value="CitrineOS, polled by the backend" />
        <Row
          label="Backend poll interval"
          value={
            diagnostics ? `${diagnostics.realtime.pollIntervalMs / 1000}s` : "—"
          }
        />
        <Text style={styles.small}>
          {diagnostics?.realtime.note ??
            "Live updates are derived from polling, not direct OCPP streaming."}
        </Text>
      </Card>

      {warnings.length > 0 || orphans.length > 0 ? (
        <Card title="Warnings">
          {warnings.map((w, i) => (
            <Banner
              key={`${w.code}-${w.transactionId}-${i}`}
              tone="warn"
              title={w.code.replace(/_/g, " ")}
            >
              {`${w.transactionId ? `${shortId(w.transactionId)}: ` : ""}${w.message}`}
            </Banner>
          ))}
          {diagnostics ? (
            <Row
              label="Duplicate event rows ignored"
              value={String(diagnostics.history.duplicateEventRowsIgnored)}
            />
          ) : null}
          {diagnostics && diagnostics.history.eventConflicts.length > 0 ? (
            <Row
              label="Event conflicts"
              value={String(diagnostics.history.eventConflicts.length)}
              tone="bad"
            />
          ) : null}
        </Card>
      ) : (
        <Card title="Warnings">
          <Text style={styles.small}>
            None.{" "}
            {diagnostics
              ? `${diagnostics.history.duplicateEventRowsIgnored} duplicate event rows ignored in the last ${diagnostics.history.transactionsConsidered} transactions.`
              : ""}
          </Text>
        </Card>
      )}

      <Card title="Recent transactions">
        {transactions.length === 0 ? (
          <Text style={styles.small}>No transactions yet.</Text>
        ) : null}
        {transactions.map((t) => {
          // CitrineOS can close an abandoned transaction itself: inactive, but no end time and no Ended event.
          const closedByCsms = t.assessment === "ended" && !t.endedAt;
          const tone: Tone =
            t.assessment === "orphaned" || closedByCsms
              ? "warn"
              : t.assessment === "live"
                ? "ok"
                : t.everCharged
                  ? "ok"
                  : "neutral";
          const label =
            t.assessment === "orphaned"
              ? "Orphaned"
              : closedByCsms
                ? "Closed by CSMS"
                : t.assessment === "live"
                  ? "In progress"
                  : t.everCharged
                    ? "Completed"
                    : "No charge";
          return (
            <View key={t.transactionId} style={styles.tx}>
              <View style={styles.txTop}>
                <Text style={styles.txId}>{shortId(t.transactionId)}</Text>
                <Pill label={label} tone={tone} />
              </View>
              <Text
                style={styles.small}
              >{`${t.energyKwh !== null ? t.energyKwh.toFixed(3) : "—"} kWh · ${clockTime(t.startedAt)} → ${t.endedAt ? clockTime(t.endedAt) : "—"}${t.stoppedReason ? ` · ${t.stoppedReason}` : ""}${t.duplicateRows ? ` · ${t.duplicateRows} duplicate rows ignored` : ""}`}</Text>
              {t.assessment === "orphaned" ? (
                <Text style={styles.warn}>
                  CSMS still flags this active, but the charger reported
                  otherwise.
                </Text>
              ) : null}
              {closedByCsms ? (
                <Text style={styles.warn}>
                  No end event was ever received; energy shown may be
                  incomplete.
                </Text>
              ) : null}
            </View>
          );
        })}
      </Card>

      <Card title="App events (this run)">
        {log.length === 0 ? (
          <Text style={styles.small}>No events yet.</Text>
        ) : null}
        {log.slice(0, 25).map((e) => (
          <Text
            key={e.id}
            style={[
              styles.logLine,
              e.level === "error" && { color: c.red },
              e.level === "warn" && { color: c.amber },
            ]}
          >
            {`${new Date(e.at).toLocaleTimeString()}  ${e.text}`}
          </Text>
        ))}
        <Text style={styles.small}>
          Application events only. This is not an OCPP message log.
        </Text>
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: s.lg, gap: s.md, paddingBottom: s.xl * 2 },
  small: { fontSize: 13, color: c.muted, lineHeight: 18 },
  warn: { fontSize: 13, color: c.amber },
  tx: { borderTopWidth: 1, borderTopColor: c.border, paddingTop: s.sm, gap: 4 },
  txTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  txId: {
    fontSize: 15,
    fontWeight: "700",
    color: c.text,
    fontVariant: ["tabular-nums"],
  },
  logLine: { fontSize: 12, color: c.text, lineHeight: 17 },
});

import { useRouter } from "expo-router";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { ago, canStart, stateInfo, type Tone } from "../src/logic";
import { useStore } from "../src/store";
import { Banner, Button, Card, Pill, Row } from "../src/ui/components";
import { useNow } from "../src/ui/hooks";
import { c, s } from "../src/ui/theme";

const CONNECTIVITY_TONE: Record<string, Tone> = {
  online: "ok",
  stale: "warn",
  offline: "bad",
  unknown: "warn",
};

export default function ChargerScreen() {
  const router = useRouter();
  const now = useNow(1000);
  const { backend, charger, session, op, ws, start, retryOp, dismissOp } =
    useStore();
  const backendOk = backend.reachable === true;
  const info = session ? stateInfo(session.state) : null;
  const gate = canStart(session, op, backendOk);
  const hasSession =
    !!session &&
    (!!session.session ||
      ["starting", "charging", "stopping"].includes(session.state));
  const fresh = session?.freshness ?? charger?.freshness ?? null;

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <View style={styles.header}>
        <Text style={styles.brand}>ChargeBridge</Text>
        <Pill
          label={
            backend.reachable === null
              ? "Backend: connecting"
              : backendOk
                ? "Backend reachable"
                : "Backend unreachable"
          }
          tone={
            backend.reachable === null ? "neutral" : backendOk ? "ok" : "bad"
          }
        />
      </View>

      {!backendOk && backend.reachable !== null ? (
        <Banner tone="bad" title="Cannot reach the ChargeBridge backend">
          {`Showing the last known data${backend.lastOkAt ? ` (from ${ago(backend.lastOkAt, now)})` : ""}. The charger state cannot be confirmed right now. ${backend.error ?? ""}`}
        </Banner>
      ) : null}

      <Card title="Charger">
        <Row
          label="Charger ID"
          value={charger?.chargerId ?? "—"}
          testID="charger-id"
        />
        <Row
          label="EVSE"
          value={
            charger
              ? `${charger.evseId} (${charger.connector.status ?? "status unknown"})`
              : "—"
          }
        />
        <Row label="Model" value={charger?.name ?? "—"} />
        <Row label="OCPP" value={charger?.protocol ?? "—"} />
      </Card>

      <Card title={backendOk ? "State" : "Last known state"}>
        {info ? (
          <>
            <Pill
              label={backendOk ? info.label : `Last known: ${info.label}`}
              tone={backendOk ? info.tone : "warn"}
            />
            <Text style={styles.hint} testID="state-hint">
              {info.hint}
            </Text>
            {session &&
            session.state === "unknown" &&
            session.lastKnownState ? (
              <Text
                style={styles.hint}
              >{`Last known state before the data became uncertain: ${stateInfo(session.lastKnownState).label}.`}</Text>
            ) : null}
          </>
        ) : (
          <Text style={styles.hint}>Waiting for charger data…</Text>
        )}
      </Card>

      <Card title="Data freshness">
        <Row
          label="Charger (per CitrineOS)"
          value={fresh ? fresh.connectivity : "—"}
          tone={fresh ? CONNECTIVITY_TONE[fresh.connectivity] : undefined}
        />
        <Row
          label="Last heard from charger"
          value={
            fresh?.lastOcppMessageAt ? ago(fresh.lastOcppMessageAt, now) : "—"
          }
        />
        <Row label="App data refreshed" value={ago(backend.lastOkAt, now)} />
        <Row
          label="Live updates"
          value={
            ws.state === "connected"
              ? "WebSocket (polled by backend)"
              : ws.state === "idle"
                ? "off"
                : "reconnecting"
          }
          tone={ws.state === "connected" ? "ok" : "warn"}
        />
        {fresh && fresh.connectivity !== "online" ? (
          <Text style={styles.warn}>{fresh.note}</Text>
        ) : null}
      </Card>

      {session &&
      session.warnings.some((w) => w.code === "orphaned_transaction") ? (
        <Banner tone="warn" title="Stale session record in CitrineOS">
          An earlier session was never closed by the charger. It is not shown as
          an active session. The first start attempt may be refused and succeed
          on retry.
        </Banner>
      ) : null}

      {op && op.status === "failed" ? (
        <Banner
          tone="bad"
          title={`${op.kind === "start" ? "Start" : "Stop"} was rejected`}
        >
          {op.message ?? ""}
        </Banner>
      ) : null}
      {op && op.status === "uncertain" ? (
        <Banner tone="warn" title="Result unknown">
          {`No response to the ${op.kind} request (${op.message ?? "timeout"}). Checking the real state; nothing is retried automatically.`}
        </Banner>
      ) : null}
      {session?.lastCommand &&
      ["failed", "unconfirmed"].includes(session.lastCommand.phase) &&
      Date.now() - Date.parse(session.lastCommand.sentAt) < 10 * 60_000 ? (
        <Banner
          tone={session.lastCommand.phase === "failed" ? "bad" : "warn"}
          title={
            session.lastCommand.phase === "failed"
              ? `Last ${session.lastCommand.kind} failed`
              : `Last ${session.lastCommand.kind} not confirmed`
          }
        >
          {session.lastCommand.detail ?? ""}
        </Banner>
      ) : null}

      <Button
        title="Start charging"
        onPress={() => void start()}
        disabled={!gate.allowed}
        busy={op?.status === "in_flight" && op.kind === "start"}
        hint={
          gate.allowed
            ? "Sends a remote start through CitrineOS. Charging is shown only once the charger reports it."
            : gate.reason
        }
      />
      {op && op.status !== "in_flight" && op.kind ? (
        <View style={styles.rowButtons}>
          {op.status === "uncertain" ? (
            <Button
              title="Retry same request"
              variant="ghost"
              onPress={() => void retryOp()}
            />
          ) : null}
          <Button title="Dismiss" variant="ghost" onPress={dismissOp} />
        </View>
      ) : null}
      {hasSession ? (
        <Button
          title="View charging session"
          variant="ghost"
          onPress={() => router.navigate("/session")}
        />
      ) : null}

      <Card title="Local connection">
        <Text style={styles.hint}>
          Direct Bluetooth control for use without internet access.
        </Text>
        <Button
          title="Connect locally (Bluetooth)"
          variant="ghost"
          disabled
          onPress={() => undefined}
          hint="Not available yet: planned for milestone M5."
        />
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: s.lg, gap: s.md, paddingBottom: s.xl * 2 },
  header: { gap: s.sm },
  brand: { fontSize: 30, fontWeight: "800", color: c.primary },
  hint: { fontSize: 15, color: c.muted, lineHeight: 21 },
  warn: { fontSize: 13, color: c.amber, lineHeight: 18 },
  rowButtons: { flexDirection: "row", gap: s.md, justifyContent: "center" },
});

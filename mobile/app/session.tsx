import { ScrollView, StyleSheet, Text } from "react-native";
import {
  ago,
  canStop,
  clockTime,
  formatDuration,
  shortId,
  stateInfo,
} from "../src/logic";
import { useActiveView, useLinkOk, useStore } from "../src/store";
import { bleTransport } from "../src/transport/ble/BleTransport";
import { transport } from "../src/transport/cloud";
import { Banner, Button, Card, Pill, Row } from "../src/ui/components";
import { useNow } from "../src/ui/hooks";
import { c, s } from "../src/ui/theme";

export default function SessionScreen() {
  const now = useNow(1000);
  const { backend, ble, mode, op, stop, retryOp, dismissOp } = useStore();
  const session = useActiveView();
  const linkOk = useLinkOk();
  const isBle = mode === "ble";
  const backendOk = linkOk;

  if (!session) {
    return (
      <ScrollView contentContainerStyle={styles.page}>
        <Banner
          tone={backend.reachable === false ? "bad" : "neutral"}
          title={
            backend.reachable === false ? "Backend unreachable" : "Loading…"
          }
        >
          {backend.reachable === false
            ? (backend.error ?? "")
            : "Waiting for the first charger update."}
        </Banner>
      </ScrollView>
    );
  }

  const info = stateInfo(session.state);
  const live = session.session;
  const done = session.lastCompleted;
  const localDone = session.localCompleted ?? null;
  const meter = live?.latestMeter ?? null;
  const gate = canStop(session, op, backendOk);
  const cmd = session.command;
  // Duration only from a verified CitrineOS start timestamp; stops counting once the session is not live.
  const durationMs = live?.startedAt ? now - Date.parse(live.startedAt) : null;
  const showDone =
    !live &&
    (done || localDone) &&
    (session.state === "completed" ||
      session.state === "preparing" ||
      session.state === "available");
  const completedDuration =
    done?.startedAt && done.endedAt
      ? Date.parse(done.endedAt) - Date.parse(done.startedAt)
      : null;
  const kwh = live ? live.energyKwh : null;
  const meterAge = meter
    ? Math.round((now - Date.parse(meter.timestamp)) / 1000)
    : null;

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Card title="Charging state">
        <Pill
          label={backendOk ? info.label : `Last known: ${info.label}`}
          tone={backendOk ? info.tone : "warn"}
        />
        <Text style={styles.hint}>{info.hint}</Text>
        {session.state === "unknown" ? (
          <Text style={styles.warn}>{session.stateReason}</Text>
        ) : null}
      </Card>

      {!backendOk ? (
        <Banner
          tone="bad"
          title={isBle ? "Bluetooth not connected" : "Backend unreachable"}
        >{isBle ? `This is the last known state from ${ago(ble.snapshotAt, now)}. The charger keeps charging without the link.` : `This is the last known state from ${ago(backend.lastOkAt, now)}.`}</Banner>
      ) : null}

      {cmd ? (
        <Banner
          tone="warn"
          title={
            cmd.kind === "start" ? "Start in progress" : "Stop in progress"
          }
        >
          {cmd.phase === "uncertain"
            ? "The backend could not confirm delivery. Waiting for evidence from the charger."
            : `Command sent. Waiting for the charger to ${cmd.kind === "start" ? "report charging" : "end the session"}.`}
        </Banner>
      ) : null}
      {op?.status === "uncertain" ? (
        <Banner
          tone="warn"
          title="Result unknown"
        >{`${op.message ?? "No response"}. Nothing is retried automatically.`}</Banner>
      ) : null}
      {op?.status === "failed" ? (
        <Banner tone="bad" title="Request rejected">
          {op.message ?? ""}
        </Banner>
      ) : null}
      {session.lastCommand &&
      ["failed", "unconfirmed"].includes(session.lastCommand.phase) &&
      Date.now() - Date.parse(session.lastCommand.sentAt) < 10 * 60_000 ? (
        <Banner
          tone={session.lastCommand.phase === "failed" ? "bad" : "warn"}
          title={`Last ${session.lastCommand.kind} ${session.lastCommand.phase === "failed" ? "failed" : "not confirmed"}`}
        >
          {session.lastCommand.detail ?? ""}
        </Banner>
      ) : null}

      <Card
        title={live ? "Current session" : showDone ? "Last session" : "Session"}
      >
        {live ? (
          <>
            <Row
              label="Energy delivered"
              value={kwh !== null ? `${kwh.toFixed(3)} kWh` : "—"}
              testID="energy"
            />
            <Row
              label="Duration"
              value={durationMs !== null ? formatDuration(durationMs) : "—"}
              testID="duration"
            />
            <Row
              label="Power (last reported)"
              value={
                meter?.powerW != null
                  ? `${(meter.powerW / 1000).toFixed(1)} kW`
                  : "not reported"
              }
            />
            <Row
              label="Meter reading"
              value={
                meter
                  ? `${meter.energyWh ?? "—"} Wh, ${clockTime(meter.timestamp)} (${meterAge}s old)`
                  : "none yet"
              }
              tone={meterAge !== null && meterAge > 60 ? "warn" : undefined}
            />
            <Row
              label="OCPP transaction ID"
              value={shortId(live.transactionId) ?? "not known (local session)"}
              testID="tx-id"
            />
            {live.localSessionId ? (
              <Row label="Local session ID" value={live.localSessionId} />
            ) : null}
            <Row label="Started" value={clockTime(live.startedAt)} />
          </>
        ) : showDone && !done && localDone ? (
          <>
            <Row label="Energy delivered" value={`${localDone.energyKwh.toFixed(3)} kWh`} />
            <Row label="Duration" value={formatDuration(localDone.durationS * 1000)} />
            <Row label="Local session ID" value={localDone.localSessionId ?? "—"} />
            <Row label="OCPP transaction ID" value="not known (local session)" />
            <Row label="Outcome" value="Ended (reported by EVerest over Bluetooth)" tone="ok" />
          </>
        ) : showDone && done ? (
          <>
            <Row
              label="Energy delivered"
              value={
                done.energyKwh !== null
                  ? `${done.energyKwh.toFixed(3)} kWh`
                  : "—"
              }
            />
            <Row
              label="Duration"
              value={
                completedDuration !== null
                  ? formatDuration(completedDuration)
                  : "—"
              }
            />
            <Row
              label="Ended"
              value={`${clockTime(done.endedAt)} (${done.stoppedReason ?? "n/a"})`}
            />
            <Row
              label="Transaction ID"
              value={shortId(done.transactionId) ?? "—"}
            />
            <Row
              label="Outcome"
              value={
                !done.endedAt
                  ? "Closed by CSMS, no end record"
                  : done.everCharged
                    ? "Completed"
                    : "Ended without charging"
              }
              tone={done.everCharged && done.endedAt ? "ok" : "warn"}
            />
          </>
        ) : (
          <Text style={styles.hint}>No active charging session.</Text>
        )}
      </Card>

      <Card title="Data">
        <Row label="Transport" value={isBle ? bleTransport.label : transport.label} testID="transport" />
        <Row
          label="Latest observation"
          value={`${clockTime(session.observedAt)} (${ago(session.observedAt, now)})`}
        />
        <Row
          label="Last charger message"
          value={isBle ? ago(ble.snapshotAt, now) : ago(session.freshness.lastOcppMessageAt, now)}
          tone={
            session.freshness.connectivity === "online" ? undefined : "warn"
          }
        />
      </Card>

      <Button
        title="Stop charging"
        variant="danger"
        onPress={() => void stop()}
        disabled={!gate.allowed}
        busy={op?.status === "in_flight" && op.kind === "stop"}
        hint={gate.allowed ? null : live ? gate.reason : null}
      />
      {op?.status === "uncertain" || op?.status === "failed" ? (
        <>
          {op.status === "uncertain" ? (
            <Button
              title="Retry same request"
              variant="ghost"
              onPress={() => void retryOp()}
            />
          ) : null}
          <Button title="Dismiss" variant="ghost" onPress={dismissOp} />
        </>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: s.lg, gap: s.md, paddingBottom: s.xl * 2 },
  hint: { fontSize: 15, color: c.muted, lineHeight: 21 },
  warn: { fontSize: 13, color: c.amber, lineHeight: 18 },
});

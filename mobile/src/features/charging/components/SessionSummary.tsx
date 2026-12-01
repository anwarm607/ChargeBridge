import { StyleSheet, Text } from 'react-native';
import { Card, Row } from '../../../components/primitives';
import { c } from '../../../components/theme';
import type { SessionView } from '../../../types';
import { clockTime, formatDuration, shortId } from '../../../utils/format';

const SHOW_LAST_SESSION_STATES = ['completed', 'preparing', 'available'];
const STALE_METER_SECONDS = 60;

/** The live session, or the last finished one, with only data that has a reliable source. */
export function SessionSummary({ view, now }: { view: SessionView; now: number }) {
  const live = view.session;
  if (live) return <LiveSession view={view} now={now} />;

  const hasFinishedSession = view.lastCompleted !== null || view.localCompleted !== null;
  const showLastSession = hasFinishedSession && SHOW_LAST_SESSION_STATES.includes(view.state);
  return (
    <Card title={showLastSession ? 'Last session' : 'Session'}>
      {showLastSession ? <FinishedSession view={view} /> : <Text style={styles.hint}>No active charging session.</Text>}
    </Card>
  );
}

function LiveSession({ view, now }: { view: SessionView; now: number }) {
  const live = view.session;
  if (!live) return null;

  const meter = live.latestMeter;
  // Duration only from a verified start timestamp: a CitrineOS transaction time, or the gateway's local session start.
  const durationMs = live.startedAt ? now - Date.parse(live.startedAt) : null;
  const meterAgeSeconds = meter ? Math.round((now - Date.parse(meter.timestamp)) / 1000) : null;
  const meterIsStale = meterAgeSeconds !== null && meterAgeSeconds > STALE_METER_SECONDS;
  const powerText =
    meter?.powerW !== null && meter?.powerW !== undefined ? `${(meter.powerW / 1000).toFixed(1)} kW` : 'not reported';
  const meterText = meter
    ? `${meter.energyWh ?? '—'} Wh, ${clockTime(meter.timestamp)} (${meterAgeSeconds}s old)`
    : 'none yet';

  return (
    <Card title="Current session">
      <Row
        label="Energy delivered"
        value={live.energyKwh !== null ? `${live.energyKwh.toFixed(3)} kWh` : '—'}
        testID="energy"
      />
      <Row label="Duration" value={durationMs !== null ? formatDuration(durationMs) : '—'} testID="duration" />
      <Row label="Power (last reported)" value={powerText} />
      <Row label="Meter reading" value={meterText} tone={meterIsStale ? 'warn' : undefined} />
      <Row
        label="OCPP transaction ID"
        value={shortId(live.transactionId) ?? 'not known (local session)'}
        testID="tx-id"
      />
      {live.localSessionId ? <Row label="Local session ID" value={live.localSessionId} /> : null}
      <Row label="Started" value={clockTime(live.startedAt)} />
    </Card>
  );
}

function describeOutcome(wasClosedByCsms: boolean, everCharged: boolean): string {
  if (wasClosedByCsms) return 'Closed by CSMS, no end record';
  if (everCharged) return 'Completed';
  return 'Ended without charging';
}

function FinishedSession({ view }: { view: SessionView }) {
  const { lastCompleted, localCompleted } = view;

  if (!lastCompleted && localCompleted) {
    return (
      <>
        <Row label="Energy delivered" value={`${localCompleted.energyKwh.toFixed(3)} kWh`} />
        <Row label="Duration" value={formatDuration(localCompleted.durationS * 1000)} />
        <Row label="Local session ID" value={localCompleted.localSessionId ?? '—'} />
        <Row label="OCPP transaction ID" value="not known (local session)" />
        <Row label="Outcome" value="Ended (reported by EVerest over Bluetooth)" tone="ok" />
      </>
    );
  }
  if (!lastCompleted) return null;

  const duration =
    lastCompleted.startedAt && lastCompleted.endedAt
      ? Date.parse(lastCompleted.endedAt) - Date.parse(lastCompleted.startedAt)
      : null;
  const wasClosedByCsms = !lastCompleted.endedAt;
  const outcome = describeOutcome(wasClosedByCsms, lastCompleted.everCharged);
  const outcomeIsGood = lastCompleted.everCharged && !wasClosedByCsms;

  return (
    <>
      <Row
        label="Energy delivered"
        value={lastCompleted.energyKwh !== null ? `${lastCompleted.energyKwh.toFixed(3)} kWh` : '—'}
      />
      <Row label="Duration" value={duration !== null ? formatDuration(duration) : '—'} />
      <Row label="Ended" value={`${clockTime(lastCompleted.endedAt)} (${lastCompleted.stoppedReason ?? 'n/a'})`} />
      <Row label="Transaction ID" value={shortId(lastCompleted.transactionId) ?? '—'} />
      <Row label="Outcome" value={outcome} tone={outcomeIsGood ? 'ok' : 'warn'} />
    </>
  );
}

const styles = StyleSheet.create({
  hint: { fontSize: 15, color: c.muted, lineHeight: 21 },
});

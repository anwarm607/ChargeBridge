import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { ago, canStart, stateInfo, type Tone } from '../src/logic';
import { useActiveView, useLinkOk, useStore } from '../src/store';
import { Banner, Button, Card, Pill, Row } from '../src/ui/components';
import { useNow } from '../src/ui/hooks';
import { c, s } from '../src/ui/theme';

const CONNECTIVITY_TONE: Record<string, Tone> = { online: 'ok', stale: 'warn', offline: 'bad', unknown: 'warn' };

export default function ChargerScreen() {
  const router = useRouter();
  const now = useNow(1000);
  const { backend, charger, op, ws, ble, mode, localAuth, start, retryOp, dismissOp, setMode, connectBle, disconnectBle } = useStore();
  const session = useActiveView();
  const linkOk = useLinkOk();
  const isBle = mode === 'ble';
  const info = session ? stateInfo(session.state) : null;
  const gate = canStart(session, op, linkOk);
  const hasSession = !!session && (!!session.session || ['starting', 'charging', 'stopping'].includes(session.state));
  const fresh = session?.freshness ?? null;
  const bleBusy = ['permission', 'scanning', 'connecting', 'verifying'].includes(ble.phase);
  const bleTone: Tone = ble.phase === 'connected' ? 'ok' : ble.phase === 'error' ? 'bad' : ble.phase === 'idle' ? 'neutral' : 'warn';

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <View style={styles.header}>
        <Text style={styles.brand}>ChargeBridge</Text>
        <View style={styles.pills}>
          <Pill label={backend.reachable === null ? 'Cloud: connecting' : backend.reachable ? 'Cloud backend reachable' : 'Cloud backend unreachable'} tone={backend.reachable === null ? 'neutral' : backend.reachable ? 'ok' : 'bad'} />
          <Pill label={ble.phase === 'connected' ? 'Bluetooth: connected' : ble.phase === 'idle' ? 'Bluetooth: not connected' : `Bluetooth: ${ble.phase}`} tone={bleTone} />
        </View>
      </View>

      <Card title="Transport (you choose)">
        <View style={styles.rowButtons}>
          <View style={styles.flex}><Button title="Cloud" variant={isBle ? 'ghost' : 'primary'} onPress={() => setMode('cloud')} /></View>
          <View style={styles.flex}><Button title="Local (Bluetooth)" variant={isBle ? 'primary' : 'ghost'} onPress={() => setMode('ble')} /></View>
        </View>
        <Text style={styles.hint} testID="current-transport">{isBle ? 'Commands go over Bluetooth directly to the charger. No internet needed.' : 'Commands go through the ChargeBridge backend and CitrineOS.'}</Text>
      </Card>

      {!isBle && !linkOk && backend.reachable !== null ? (
        <Banner tone="bad" title="Cannot reach the ChargeBridge backend">
          {`Showing the last known data${backend.lastOkAt ? ` (from ${ago(backend.lastOkAt, now)})` : ''}. The charger state cannot be confirmed right now. ${backend.error ?? ''}`}
        </Banner>
      ) : null}
      {isBle && !linkOk ? (
        <Banner tone="warn" title="Not connected over Bluetooth">Use "Connect locally (Bluetooth)" below. The cloud backend is not needed for local control.</Banner>
      ) : null}

      <Card title="Charger">
        <Row label="Charger ID" value={session?.chargerId ?? charger?.chargerId ?? '—'} testID="charger-id" />
        <Row label="EVSE" value={session ? `${session.evseId}${isBle ? (ble.snapshot ? ` (${ble.snapshot.evState})` : '') : charger ? ` (${charger.connector.status ?? 'status unknown'})` : ''}` : '—'} />
        <Row label={isBle ? 'Verified identity' : 'Model'} value={isBle ? (ble.verified ? `${ble.identity?.chargerId} (protocol v${ble.identity?.protocol})` : 'not verified') : (charger?.name ?? '—')} tone={isBle ? (ble.verified ? 'ok' : 'warn') : undefined} />
        <Row label={isBle ? 'Link' : 'OCPP'} value={isBle ? 'BLE (local)' : (charger?.protocol ?? '—')} />
        {ble.snapshot ? <Row label="EVerest OCPP link" value={ble.snapshot.ocpp} tone={ble.snapshot.ocpp === 'connected' ? 'ok' : 'warn'} /> : null}
      </Card>

      <Card title={linkOk ? 'State' : 'Last known state'}>
        {info ? (
          <>
            <Pill label={linkOk ? info.label : `Last known: ${info.label}`} tone={linkOk ? info.tone : 'warn'} />
            <Text style={styles.hint} testID="state-hint">{info.hint}</Text>
            {session && session.state === 'unknown' && session.lastKnownState ? <Text style={styles.hint}>{`Last known state before the data became uncertain: ${stateInfo(session.lastKnownState).label}.`}</Text> : null}
          </>
        ) : (
          <Text style={styles.hint}>{isBle ? 'No data over Bluetooth yet.' : 'Waiting for charger data…'}</Text>
        )}
      </Card>

      <Card title="Data freshness">
        <Row label={isBle ? 'Local link' : 'Charger (per CitrineOS)'} value={fresh ? fresh.connectivity : '—'} tone={fresh ? CONNECTIVITY_TONE[fresh.connectivity] : undefined} />
        <Row label={isBle ? 'Last status from charger' : 'Last heard from charger'} value={isBle ? ago(ble.snapshotAt, now) : fresh?.lastOcppMessageAt ? ago(fresh.lastOcppMessageAt, now) : '—'} />
        <Row label="Cloud data refreshed" value={ago(backend.lastOkAt, now)} />
        <Row label="Cloud live updates" value={ws.state === 'connected' ? 'WebSocket (polled by backend)' : ws.state === 'idle' ? 'off' : 'reconnecting'} tone={ws.state === 'connected' ? 'ok' : 'warn'} />
        {fresh && fresh.connectivity !== 'online' ? <Text style={styles.warn}>{fresh.note}</Text> : null}
      </Card>

      {!isBle && session && session.warnings.some((w) => w.code === 'orphaned_transaction') ? (
        <Banner tone="warn" title="Stale session record in CitrineOS">
          An earlier session was never closed by the charger. It is not shown as an active session. The first start attempt may be refused and succeed on retry.
        </Banner>
      ) : null}

      {op && op.status === 'failed' ? <Banner tone="bad" title={`${op.kind === 'start' ? 'Start' : 'Stop'} was rejected (${op.via === 'ble' ? 'Bluetooth' : 'cloud'})`}>{op.message ?? ''}</Banner> : null}
      {op && op.status === 'uncertain' ? (
        <Banner tone="warn" title="Result unknown">
          {`No response to the ${op.kind} request over ${op.via === 'ble' ? 'Bluetooth' : 'the cloud'} (${op.message ?? 'timeout'}). Checking the real state; nothing is retried automatically and the other transport is not used.`}
        </Banner>
      ) : null}
      {!isBle && session?.lastCommand && ['failed', 'unconfirmed'].includes(session.lastCommand.phase) && Date.now() - Date.parse(session.lastCommand.sentAt) < 10 * 60_000 ? (
        <Banner tone={session.lastCommand.phase === 'failed' ? 'bad' : 'warn'} title={session.lastCommand.phase === 'failed' ? `Last ${session.lastCommand.kind} failed` : `Last ${session.lastCommand.kind} not confirmed`}>
          {session.lastCommand.detail ?? ''}
        </Banner>
      ) : null}
      {isBle && localAuth ? (
        <Banner tone={localAuth.result === 'accepted' ? 'ok' : 'bad'} title={localAuth.result === 'accepted' ? 'Local authorization: accepted' : 'Local authorization: refused'}>
          {`${localAuth.detail} (${ago(localAuth.at, now)})`}
        </Banner>
      ) : null}

      <Button title="Start charging" onPress={() => void start()} disabled={!gate.allowed} busy={op?.status === 'in_flight' && op.kind === 'start'} hint={gate.allowed ? (isBle ? 'Sends the local token over Bluetooth. EVerest decides; charging is shown only once it reports Charging.' : 'Sends a remote start through CitrineOS. Charging is shown only once the charger reports it.') : gate.reason} />
      {op && op.status !== 'in_flight' ? (
        <View style={styles.rowButtons}>
          {op.status === 'uncertain' ? <Button title="Retry same request" variant="ghost" onPress={() => void retryOp()} /> : null}
          <Button title="Dismiss" variant="ghost" onPress={dismissOp} />
        </View>
      ) : null}
      {hasSession ? <Button title="View charging session" variant="ghost" onPress={() => router.navigate('/session')} /> : null}

      <Card title="Local connection">
        <Text style={styles.hint}>Direct Bluetooth control for use without internet access.</Text>
        <Row label="Adapter" value={ble.adapter} />
        <Row label="Status" value={ble.phase === 'idle' ? 'not connected' : ble.phase} tone={bleTone} />
        {ble.discovered.length > 0 ? <Row label="Discovered" value={ble.discovered.map((d) => `${d.name ?? 'charger'} (${d.rssi ?? '?'} dBm)`).join(', ')} /> : null}
        {ble.error ? <Text style={styles.warn}>{ble.error}</Text> : null}
        {ble.rejected.map((r) => <Text key={r.id} style={styles.warn}>{`Rejected ${r.id}: ${r.reason}`}</Text>)}
        {ble.phase === 'connected' ? (
          <Button title="Disconnect Bluetooth" variant="ghost" onPress={() => void disconnectBle()} />
        ) : (
          <Button title="Connect locally (Bluetooth)" variant="ghost" busy={bleBusy} disabled={bleBusy} onPress={() => { setMode('ble'); void connectBle(); }} hint={bleBusy ? 'Scanning for a ChargeBridge charger…' : 'Scans for the charger service, connects and verifies the charger identity.'} />
        )}
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: s.lg, gap: s.md, paddingBottom: s.xl * 2 },
  header: { gap: s.sm },
  pills: { gap: s.xs },
  brand: { fontSize: 30, fontWeight: '800', color: c.primary },
  hint: { fontSize: 15, color: c.muted, lineHeight: 21 },
  warn: { fontSize: 13, color: c.amber, lineHeight: 18 },
  rowButtons: { flexDirection: 'row', gap: s.md, justifyContent: 'center' },
  flex: { flex: 1 },
});

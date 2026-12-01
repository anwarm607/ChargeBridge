import { Text } from 'react-native';
import { Card, Row } from '../../../components/primitives';
import type { ChargerSummary, Diagnostics, SessionView } from '../../../types';
import { shortId } from '../../../utils/format';
import { stateInfo } from '../../charging/stateInfo';
import { typography } from '../../../components/typography';

interface Props {
  charger: ChargerSummary | null;
  session: SessionView | null;
  diagnostics: Diagnostics | null;
}

export function ChargerSessionCard({ charger, session, diagnostics }: Props) {
  const pollSeconds = diagnostics ? `${diagnostics.realtime.pollIntervalMs / 1000}s` : '—';
  return (
    <Card title="Charger and session">
      <Row label="Charger" value={charger ? `${charger.chargerId} / EVSE ${charger.evseId}` : '—'} />
      <Row label="OCPP protocol" value={charger?.protocol ?? '—'} />
      <Row label="Session state" value={session ? stateInfo(session.state).label : '—'} />
      <Row label="State reason" value={session?.stateReason ?? '—'} />
      <Row label="OCPP transaction" value={shortId(session?.session?.transactionId) ?? 'none'} />
      <Row label="Data source" value="CitrineOS, polled by the backend" />
      <Row label="Backend poll interval" value={pollSeconds} />
      <Text style={typography.note}>
        {diagnostics?.realtime.note ?? 'Live updates are derived from polling, not direct OCPP streaming.'}
      </Text>
    </Card>
  );
}

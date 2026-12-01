import { Card, Row } from '../../../components/primitives';
import type { BleState } from '../../../transport/ble/bleState';
import type { ChargerSummary, SessionView } from '../../../types';

interface Props {
  view: SessionView | null;
  charger: ChargerSummary | null;
  ble: BleState;
  isBle: boolean;
}

function evseLabel({ view, charger, ble, isBle }: Props): string {
  if (!view) return '—';
  if (isBle) return ble.observation ? `${view.evseId} (${ble.observation.snapshot.evState})` : `${view.evseId}`;
  if (charger) return `${view.evseId} (${charger.connector.status ?? 'status unknown'})`;
  return `${view.evseId}`;
}

export function ChargerDetails(props: Props) {
  const { view, charger, ble, isBle } = props;
  const ocppLink = ble.observation?.snapshot.ocpp;
  const identityText = ble.verified
    ? `${ble.identity?.chargerId} (protocol v${ble.identity?.protocol})`
    : 'not verified';

  return (
    <Card title="Charger">
      <Row label="Charger ID" value={view?.chargerId ?? charger?.chargerId ?? '—'} testID="charger-id" />
      <Row label="EVSE" value={evseLabel(props)} />
      {isBle ? (
        <Row label="Verified identity" value={identityText} tone={ble.verified ? 'ok' : 'warn'} />
      ) : (
        <Row label="Model" value={charger?.name ?? '—'} />
      )}
      <Row label={isBle ? 'Link' : 'OCPP'} value={isBle ? 'BLE (local)' : (charger?.protocol ?? '—')} />
      {ocppLink ? (
        <Row label="EVerest OCPP link" value={ocppLink} tone={ocppLink === 'connected' ? 'ok' : 'warn'} />
      ) : null}
    </Card>
  );
}

import { Card, Row } from '../../../components/primitives';
import { API_BASE } from '../../../config';
import type { ChargerSummary, Diagnostics } from '../../../types';
import { ago } from '../../../utils/format';
import type { BackendStatus, WebSocketStatus } from '../../charging/store';
import type { Tone } from '../../../components/theme';

const WEBSOCKET_TONE: Record<string, Tone> = {
  connected: 'ok',
  connecting: 'warn',
  reconnecting: 'warn',
  idle: 'neutral',
};

interface Props {
  backend: BackendStatus;
  webSocket: WebSocketStatus;
  charger: ChargerSummary | null;
  diagnostics: Diagnostics | null;
  now: number;
}

function connectivityTone(connectivity: string): Tone {
  return connectivity === 'online' ? 'ok' : 'warn';
}

function reachability(isReachable: boolean | null | undefined): { value: string; tone?: Tone } {
  if (isReachable === null || isReachable === undefined) return { value: '—' };
  return isReachable ? { value: 'reachable', tone: 'ok' } : { value: 'unreachable', tone: 'bad' };
}

export function ConnectivityCard({ backend, webSocket, charger, diagnostics, now }: Props) {
  const backendStatus =
    backend.reachable === null ? { value: 'checking', tone: 'neutral' as Tone } : reachability(backend.reachable);
  const citrineApi = reachability(diagnostics?.citrineos.apiReachable);
  const citrineData = reachability(diagnostics?.citrineos.dataLayerReachable);
  const chargerFreshness = charger?.freshness;
  const chargerTone = chargerFreshness ? connectivityTone(chargerFreshness.connectivity) : undefined;

  return (
    <Card title="Connectivity">
      <Row label="Backend" value={backendStatus.value} tone={backendStatus.tone} />
      <Row label="Backend URL" value={API_BASE} />
      <Row label="Last successful read" value={ago(backend.lastOkAt, now)} />
      <Row
        label="WebSocket"
        value={`${webSocket.state}${webSocket.attempt > 0 ? ` (attempt ${webSocket.attempt})` : ''}`}
        tone={WEBSOCKET_TONE[webSocket.state]}
      />
      <Row label="Last WS message" value={ago(webSocket.lastMessageAt, now)} />
      <Row label="CitrineOS API" value={citrineApi.value} tone={citrineApi.tone} />
      <Row label="CitrineOS data" value={citrineData.value} tone={citrineData.tone} />
      <Row
        label="Charger (per CitrineOS)"
        value={
          chargerFreshness
            ? `${chargerFreshness.connectivity}, heard ${ago(chargerFreshness.lastOcppMessageAt, now)}`
            : '—'
        }
        tone={chargerTone}
      />
    </Card>
  );
}

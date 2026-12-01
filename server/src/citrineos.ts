import type { Config } from './config.js';
import type { ConnectorRow, MeterRow, StationRow, StatusRow, TransactionRow } from './types.js';

/** Raised when we cannot tell whether the upstream acted on a request (timeout / connection lost mid-request). */
export class UncertainOutcomeError extends Error {}
/** Raised when the upstream definitely did not accept the request. */
export class UpstreamRejectedError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

interface CachedJwt {
  value: string;
  expiresAtMs: number;
}

function jwtExpiryMs(jwt: string): number {
  try {
    const payload = JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8')) as { exp?: number };
    if (typeof payload.exp === 'number') return payload.exp * 1000;
  } catch {
    /* fall through */
  }
  return Date.now() + 5 * 60_000; // unknown expiry: renew conservatively
}

export const SNAPSHOT_QUERY = /* GraphQL */ `
  query Snapshot($station: String!, $evse: Int!, $limit: Int!) {
    ChargingStations(where: { ocppConnectionName: { _eq: $station } }) {
      ocppConnectionName
      isOnline
      protocol
      lastConnectedAt
      latestOcppMessageTimestamp
      chargePointVendor
      chargePointModel
      chargePointSerialNumber
      firmwareVersion
    }
    Connectors(where: { evseId: { _eq: $evse }, ChargingStation: { ocppConnectionName: { _eq: $station } } }) {
      evseId
      connectorId
      status
      timestamp
      errorCode
    }
    StatusNotifications(
      where: { evseId: { _eq: $evse }, ChargingStation: { ocppConnectionName: { _eq: $station } } }
      order_by: { timestamp: desc }
      limit: 40
    ) {
      connectorStatus
      timestamp
    }
    Transactions(
      where: { ChargingStation: { ocppConnectionName: { _eq: $station } } }
      order_by: [{ startTime: desc_nulls_last }, { id: desc }]
      limit: $limit
    ) {
      transactionId
      isActive
      totalKwh
      chargingState
      stoppedReason
      startTime
      endTime
      evseId
      remoteStartId
      updatedAt
      Authorization {
        idToken
      }
      TransactionEvents(order_by: [{ seqNo: asc }, { id: asc }]) {
        id
        seqNo
        eventType
        triggerReason
        offline
        timestamp
        idTokenValue
        transactionInfo
      }
    }
  }
`;

const METER_QUERY = /* GraphQL */ `
  query Meter($tx: String!) {
    MeterValues(where: { transactionId: { _eq: $tx } }, order_by: [{ timestamp: asc }, { id: asc }]) {
      id
      timestamp
      sampledValue
    }
  }
`;

export interface Snapshot {
  station: StationRow | null;
  connector: ConnectorRow | null;
  statusHistory: StatusRow[]; // newest first
  transactions: TransactionRow[];
}

export class CitrineClient {
  private jwt: CachedJwt | null = null;
  private jwtInFlight: Promise<string> | null = null;

  constructor(private readonly cfg: Config) {}

  // ---- development JWT (stays on the server; never returned by any route) ----
  private async token(forceRenew = false): Promise<string> {
    if (!forceRenew && this.jwt && this.jwt.expiresAtMs - Date.now() > 60_000) return this.jwt.value;
    this.jwtInFlight ??= (async () => {
      try {
        const res = await this.http('POST', `${this.cfg.CITRINEOS_URL}/dev/token`, {
          roles: this.cfg.DEV_JWT_ROLES.split(',').map((r) => r.trim()),
          tenantId: this.cfg.TENANT_ID,
        });
        const body = (await res.json()) as { accessToken?: string };
        if (!res.ok || !body.accessToken) throw new Error(`CitrineOS /dev/token failed (HTTP ${res.status})`);
        this.jwt = { value: body.accessToken, expiresAtMs: jwtExpiryMs(body.accessToken) };
        return body.accessToken;
      } finally {
        this.jwtInFlight = null;
      }
    })();
    return this.jwtInFlight;
  }

  get jwtExpiresAt(): string | null {
    return this.jwt ? new Date(this.jwt.expiresAtMs).toISOString() : null;
  }

  private async http(
    method: string,
    url: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Response> {
    return fetch(url, {
      method,
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(this.cfg.HTTP_TIMEOUT_MS),
    });
  }

  private async authed(
    method: string,
    path: string,
    query: Record<string, string | number>,
    body: unknown,
  ): Promise<Response> {
    const qs = new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)])).toString();
    const url = `${this.cfg.CITRINEOS_URL}${path}?${qs}`;
    let res = await this.http(method, url, body, { authorization: `Bearer ${await this.token()}` });
    if (res.status === 401) {
      res = await this.http(method, url, body, { authorization: `Bearer ${await this.token(true)}` });
    }
    return res;
  }

  // ---- command plane: CitrineOS REST (verified in M1/M2) ----
  /**
   * POST /ocpp/2.0.1/evdriver/requestStartTransaction. `success:true` only means CitrineOS sent the OCPP call;
   * it does NOT mean the charger accepted it or that charging started.
   */
  async requestStart(remoteStartId: number): Promise<void> {
    await this.command('/ocpp/2.0.1/evdriver/requestStartTransaction', {
      remoteStartId,
      evseId: this.cfg.EVSE_ID,
      idToken: { idToken: this.cfg.ID_TOKEN, type: this.cfg.ID_TOKEN_TYPE },
    });
  }

  async requestStop(transactionId: string): Promise<void> {
    await this.command('/ocpp/2.0.1/evdriver/requestStopTransaction', { transactionId });
  }

  private async command(path: string, body: unknown): Promise<void> {
    // Authentication happens first: if it fails, nothing was sent, so the outcome is certain (failed).
    try {
      await this.token();
    } catch (err) {
      throw new UpstreamRejectedError(`cannot authenticate to CitrineOS: ${(err as Error).message}`);
    }
    let res: Response;
    try {
      res = await this.authed('POST', path, { identifier: this.cfg.STATION_ID, tenantId: this.cfg.TENANT_ID }, body);
    } catch (err) {
      const code = (err as { cause?: { code?: string } }).cause?.code;
      if (code === 'ECONNREFUSED' || code === 'ENOTFOUND') {
        throw new UpstreamRejectedError(`CitrineOS unreachable (${code}); command not sent`);
      }
      // Timeout or connection lost after the request may have left: the command may or may not have been delivered.
      throw new UncertainOutcomeError(`no response from CitrineOS (${(err as Error).message})`);
    }
    const text = await res.text();
    if (res.status >= 400 && res.status < 500) {
      throw new UpstreamRejectedError(
        `CitrineOS rejected the request (HTTP ${res.status}): ${text.slice(0, 200)}`,
        res.status,
      );
    }
    if (!res.ok) throw new UncertainOutcomeError(`CitrineOS error HTTP ${res.status}`);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new UncertainOutcomeError('unparseable CitrineOS response');
    }
    const first = Array.isArray(parsed) ? parsed[0] : parsed;
    if (!first || (first as { success?: boolean }).success !== true) {
      throw new UpstreamRejectedError(`CitrineOS did not send the command: ${text.slice(0, 200)}`);
    }
  }

  // ---- read plane: CitrineOS Hasura GraphQL (same data CitrineOS's own operator UI reads) ----
  private async graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const res = await this.http(
      'POST',
      this.cfg.HASURA_URL,
      { query, variables },
      this.cfg.HASURA_ADMIN_SECRET ? { 'x-hasura-admin-secret': this.cfg.HASURA_ADMIN_SECRET } : {},
    );
    const body = (await res.json()) as { data?: T; errors?: Array<{ message: string }> };
    if (!res.ok || body.errors || !body.data) {
      throw new Error(`GraphQL error: ${body.errors?.[0]?.message ?? `HTTP ${res.status}`}`);
    }
    return body.data;
  }

  async snapshot(limit = 10): Promise<Snapshot> {
    const d = await this.graphql<{
      ChargingStations: StationRow[];
      Connectors: ConnectorRow[];
      StatusNotifications: StatusRow[];
      Transactions: TransactionRow[];
    }>(SNAPSHOT_QUERY, {
      station: this.cfg.STATION_ID,
      evse: this.cfg.EVSE_ID,
      limit,
    });
    return {
      station: d.ChargingStations[0] ?? null,
      connector: d.Connectors[0] ?? null,
      statusHistory: d.StatusNotifications,
      transactions: d.Transactions,
    };
  }

  async transaction(transactionId: string): Promise<TransactionRow | null> {
    const d = await this.graphql<{ Transactions: TransactionRow[] }>(
      /* GraphQL */ `
        query Tx($tx: String!, $station: String!) {
          Transactions(
            where: { transactionId: { _eq: $tx }, ChargingStation: { ocppConnectionName: { _eq: $station } } }
            limit: 1
          ) {
            transactionId
            isActive
            totalKwh
            chargingState
            stoppedReason
            startTime
            endTime
            evseId
            remoteStartId
            updatedAt
            Authorization {
              idToken
            }
            TransactionEvents(order_by: [{ seqNo: asc }, { id: asc }]) {
              id
              seqNo
              eventType
              triggerReason
              offline
              timestamp
              idTokenValue
              transactionInfo
            }
          }
        }
      `,
      { tx: transactionId, station: this.cfg.STATION_ID },
    );
    return d.Transactions[0] ?? null;
  }

  async meterValues(transactionId: string): Promise<MeterRow[]> {
    const d = await this.graphql<{ MeterValues: MeterRow[] }>(METER_QUERY, { tx: transactionId });
    return d.MeterValues;
  }

  async transactions(limit: number): Promise<TransactionRow[]> {
    return (await this.snapshot(limit)).transactions;
  }

  /** CitrineOS API reachability (GET /health/ready is unauthenticated). */
  async apiHealth(): Promise<{ reachable: boolean; status: string | null; detail?: string }> {
    try {
      const res = await this.http('GET', `${this.cfg.CITRINEOS_URL}/health/ready`);
      const body = (await res.json()) as { status?: string };
      return { reachable: true, status: body.status ?? null };
    } catch (err) {
      return { reachable: false, status: null, detail: (err as Error).message };
    }
  }

  async dataLayerHealth(): Promise<{ reachable: boolean; detail?: string }> {
    try {
      await this.graphql<unknown>('{ __typename }', {});
      return { reachable: true };
    } catch (err) {
      return { reachable: false, detail: (err as Error).message };
    }
  }
}

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { AppError, type ChargingService } from './charging.js';

const chargerParams = z.object({ chargerId: z.string().min(1).max(64) });
const txParams = z.object({ transactionId: z.string().uuid() });
const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  chargerId: z.string().optional(),
});
const cmdBody = z
  .object({ requestId: z.string().min(8).max(64).optional() })
  .strict()
  .optional();

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new AppError(400, 'invalid_request', z.prettifyError(r.error));
  return r.data;
}

export async function registerRoutes(app: FastifyInstance, svc: ChargingService, startedAt: number): Promise<void> {
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof AppError) {
      return reply.status(err.status).send({ error: { code: err.code, message: err.message, details: err.details } });
    }
    const e = err as { statusCode?: number; message: string };
    const status = e.statusCode && e.statusCode < 500 ? e.statusCode : 500;
    if (status === 500) app.log.error(err);
    return reply.status(status).send({
      error: {
        code: status === 500 ? 'internal_error' : 'bad_request',
        message: status === 500 ? 'Internal error' : e.message,
      },
    });
  });
  app.setNotFoundHandler((_req, reply) =>
    reply.status(404).send({ error: { code: 'not_found', message: 'No such route' } }),
  );

  app.get('/health', async () => ({
    status: 'ok',
    service: 'chargebridge-server',
    time: new Date().toISOString(),
    uptimeS: Math.round((Date.now() - startedAt) / 1000),
  }));

  app.get('/chargers', async () => ({ chargers: [svc.chargerSummary()] }));
  app.get('/chargers/:chargerId', async (req) => {
    const { chargerId } = parse(chargerParams, req.params);
    svc.assertCharger(chargerId);
    return svc.chargerSummary();
  });
  app.get('/chargers/:chargerId/session', async (req) => {
    const { chargerId } = parse(chargerParams, req.params);
    svc.assertCharger(chargerId);
    return svc.sessionView();
  });

  const command =
    (kind: 'start' | 'stop') =>
    async (req: { params: unknown; body: unknown; headers: Record<string, unknown> }, reply: FastifyReply) => {
      const { chargerId } = parse(chargerParams, req.params);
      svc.assertCharger(chargerId);
      const body = parse(cmdBody, req.body ?? undefined);
      const header =
        typeof req.headers['idempotency-key'] === 'string' ? (req.headers['idempotency-key'] as string) : undefined;
      const key = header ?? body?.requestId;
      if (key !== undefined) parse(z.string().min(8).max(64), key);
      const res = kind === 'start' ? await svc.startCharging(key) : await svc.stopCharging(key);
      if (res.replay) reply.header('idempotent-replay', 'true');
      return reply.status(res.status).send(res.body);
    };
  app.post('/chargers/:chargerId/start', command('start'));
  app.post('/chargers/:chargerId/stop', command('stop'));

  app.get('/transactions', async (req) => {
    const q = parse(listQuery, req.query);
    if (q.chargerId) svc.assertCharger(q.chargerId);
    return { transactions: svc.transactions(q.limit) };
  });
  app.get('/transactions/:transactionId', async (req) => {
    const { transactionId } = parse(txParams, req.params);
    return svc.transactionDetail(transactionId);
  });

  app.get('/diagnostics', async () => svc.diagnostics());

  // Application WebSocket: normalized updates derived from one shared poll loop (see README).
  app.get('/ws', { websocket: true }, (socket) => {
    socket.send(JSON.stringify(svc.snapshotMessage()));
    const onMsg = (m: unknown) => socket.send(JSON.stringify(m));
    svc.on('message', onMsg);
    svc.wsClients++;
    socket.on('close', () => {
      svc.off('message', onMsg);
      svc.wsClients--;
    });
  });
}

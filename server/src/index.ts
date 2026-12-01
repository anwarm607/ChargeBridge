import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import { CitrineClient } from './citrineos.js';
import { ChargingService } from './charging.js';
import { loadConfig } from './config.js';
import { registerRoutes } from './routes.js';

const cfg = loadConfig();
const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'info', redact: ['req.headers.authorization'] } });
const svc = new ChargingService(cfg, new CitrineClient(cfg));

await app.register(websocket);
await registerRoutes(app, svc, Date.now());

svc.start();
app.addHook('onClose', async () => svc.stop());
await app.listen({ host: cfg.HOST, port: cfg.PORT });
if (cfg.HOST !== '127.0.0.1' && cfg.HOST !== 'localhost') {
  app.log.warn(`Listening on ${cfg.HOST}: the API has no authentication. Use only on a trusted local network.`);
}

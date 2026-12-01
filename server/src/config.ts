import { z } from 'zod';

const schema = z.object({
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  CITRINEOS_URL: z.url().default('http://127.0.0.1:8080'),
  HASURA_URL: z.url().default('http://127.0.0.1:8090/v1/graphql'),
  HASURA_ADMIN_SECRET: z.string().optional(),
  TENANT_ID: z.coerce.number().int().default(1),
  STATION_ID: z.string().min(1).default('cp001'),
  EVSE_ID: z.coerce.number().int().min(1).default(1),
  ID_TOKEN: z.string().min(1).default('CB000001'),
  ID_TOKEN_TYPE: z.string().min(1).default('ISO14443'),
  DEV_JWT_ROLES: z.string().default('admin'),
  POLL_INTERVAL_MS: z.coerce.number().int().min(250).default(2000),
  STALE_AFTER_S: z.coerce.number().int().min(10).default(150),
  START_TIMEOUT_S: z.coerce.number().int().min(10).default(150),
  STOP_TIMEOUT_S: z.coerce.number().int().min(10).default(60),
  HTTP_TIMEOUT_MS: z.coerce.number().int().min(500).default(8000),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid configuration: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

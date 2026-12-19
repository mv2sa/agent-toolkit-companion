import {
  createServiceHost,
  OPENCHAMBER_HOST_CALLBACK_URL_ENV,
  OPENCHAMBER_SERVICE_DATA_DIR,
} from '@openchamber/sdk';
import { CompanionRunner } from './runner.ts';
import { createCompanionServer } from './server.ts';

const port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
const token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? '';

if (!Number.isInteger(port) || port < 1 || port > 65535 || !token) {
  throw new Error('OpenChamber service configuration unavailable.');
}

const serviceHost = process.env[OPENCHAMBER_HOST_CALLBACK_URL_ENV]
  ? createServiceHost({ env: process.env })
  : undefined;

const runner = new CompanionRunner({
  serviceHost,
  dataDir: process.env[OPENCHAMBER_SERVICE_DATA_DIR],
});
const server = createCompanionServer({ runner, token });

const shutdown = () => {
  runner.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2500).unref();
};

process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);

server.listen(port, '127.0.0.1');

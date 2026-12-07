/** CLI entry: `npm run netserver` (PORT env var overrides the default 8090). */
import { startServer } from './server';
import { MP_DEFAULT_PORT } from '../shared/net/protocol';

const port = Number(process.env.PORT ?? MP_DEFAULT_PORT);
startServer(port, (m) => console.log(`[${new Date().toISOString()}] ${m}`)).catch((e) => {
  console.error('netserver failed to start:', e);
  process.exit(1);
});

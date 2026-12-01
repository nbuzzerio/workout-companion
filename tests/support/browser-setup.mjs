import { preview } from 'vite';
import { createServer } from 'node:net';
import { once } from 'node:events';

// The preview is shared. Each test owns a fresh loopback API and SQLite database.
export default async function setup() {
  // Keep an existing development PSS on 4317 isolated from test traffic.
  if (!process.env.WORKOUT_SYNC_TEST_PORT) {
    const reservation = createServer();
    reservation.listen(0, '127.0.0.1');
    await once(reservation, 'listening');
    process.env.WORKOUT_SYNC_TEST_PORT = String(reservation.address().port);
    await new Promise(resolve => reservation.close(resolve));
  }
  const port = Number(process.env.WORKOUT_SYNC_TEST_PORT);
  const frontend = await preview({ preview: { port: 5174, strictPort: true, host: '127.0.0.1', proxy: { '/api/v1': { target: `http://127.0.0.1:${port}`, changeOrigin: false } } } });
  return async () => { frontend.httpServer.closeAllConnections(); await new Promise(resolve => frontend.httpServer.close(resolve)); };
}

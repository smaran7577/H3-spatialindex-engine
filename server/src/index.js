import { fileURLToPath } from 'node:url';
import path from 'node:path';
import http from 'node:http';
import { createApp } from './app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultSeedFile = path.resolve(__dirname, '../data/seed-drivers.json');

const port = Number(process.env.PORT ?? 3001);
const seedFile = process.env.SEED_FILE ?? defaultSeedFile;

const { app, state, attachWebSocket } = createApp({ seedFile });
const server = http.createServer(app);
attachWebSocket(server);

server.listen(port, () => {
  console.log(
    `RideGrid API listening on http://localhost:${port} (n=${state.drivers.size}, layout=${state.layout})`
  );
});

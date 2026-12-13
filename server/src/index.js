import { fileURLToPath } from 'node:url';
import path from 'node:path';
import http from 'node:http';
import { createApp } from './app.js';
import { createRedisClient } from './redis.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultSeedFile = path.resolve(__dirname, '../data/seed-drivers.json');

const port = Number(process.env.PORT ?? 3001);
const seedFile = process.env.SEED_FILE ?? defaultSeedFile;

const redisClient = await createRedisClient(process.env.REDIS_URL);
const { app, sim, attachWebSocket } = createApp({ seedFile, redisClient });
const server = http.createServer(app);
attachWebSocket(server);

server.listen(port, () => {
  console.log(
    `RideGrid API listening on http://localhost:${port} (city=${sim.cityId}, n=${sim.drivers.size}, redis=${Boolean(redisClient)})`
  );
});

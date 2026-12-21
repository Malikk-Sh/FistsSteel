import { serve } from './server';
const port = Number(process.env.PORT || 3000);
const maxRooms = Number(process.env.MAX_ROOMS || 8);
if (!Number.isInteger(maxRooms) || maxRooms < 1 || maxRooms > 64) throw Error('MAX_ROOMS must be 1..64');
const app = await serve({
  host: process.env.HOST || '0.0.0.0',
  port,
  maxRooms,
  origins: process.env.DUEL_ORIGINS?.split(',').map((o) => o.trim()),
});
console.log('FistsSteel • HTTP + WebSocket /duel • port', port);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void app.stop());

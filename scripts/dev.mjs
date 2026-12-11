import process from 'node:process';
import { startServer } from './local-server.mjs';
const app = await startServer({ port:Number(process.env.PORT || 8788) });
console.log(`DDL local: ${app.url}\nLocal SQLite: .local/ddl.sqlite\nAuthentication bypass is limited to loopback. This server is not a production server.`);
process.on('SIGINT',async () => { await app.close(); process.exit(0); });

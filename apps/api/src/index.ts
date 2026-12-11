import { app } from './app.js';
import { pool } from './db.js';
import { migrate } from './migrate.js';

const port = Number(process.env.API_PORT ?? 4000);

const applied = await migrate(pool);
if (applied.length) console.log(`Applied migrations: ${applied.join(', ')}`);

app.listen(port, () => {
  console.log(`API listening on http://localhost:${port}`);
});

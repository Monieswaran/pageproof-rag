import { app } from './app.js';
import { pool } from './db.js';
import { migrate } from './migrate.js';
import { resumePendingIndexing } from './modules/indexing/indexing.service.js';

const port = Number(process.env.API_PORT ?? 4000);

const applied = await migrate(pool);
if (applied.length) console.log(`Applied migrations: ${applied.join(', ')}`);

// Before listen: recovery fails every unparsed 'processing' version, so no
// upload may be in progress in this process yet.
const resumed = await resumePendingIndexing();
if (resumed) console.log(`Resumed indexing of ${resumed} document version(s)`);

app.listen(port, () => {
  console.log(`API listening on http://localhost:${port}`);
});

if (!process.env.GEMINI_API_KEY?.trim())
  console.warn(
    'GEMINI_API_KEY is not set: uploaded documents will fail to index until it is.',
  );

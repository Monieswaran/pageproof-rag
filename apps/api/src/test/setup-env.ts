import { inject } from 'vitest';

// Runs before each test file's imports: db.ts and auth.service.ts read these at load,
// so the app under test talks to the <db>_test database, never the dev one.
process.env.DATABASE_URL = inject('testDatabaseUrl');
process.env.JWT_SECRET = 'test-only-secret-at-least-32-characters-long';
process.env.AUTH_RATE_LIMIT_MAX = '5';
delete process.env.JWT_EXPIRES_IN_SECONDS;
delete process.env.COOKIE_SECURE;
// vitest.config.ts loads the real .env: never let tests reach OpenAI with a real key
delete process.env.OPENAI_API_KEY;

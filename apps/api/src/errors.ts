import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';

/** An error whose message is safe to send to the client. */
export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// body-parser's errors carry a 4xx status and expose: true
const isClientError = (
  err: unknown,
): err is { status: number; type?: string; message: string } =>
  typeof err === 'object' &&
  err !== null &&
  'status' in err &&
  'expose' in err &&
  err.expose === true &&
  typeof err.status === 'number';

/** Last middleware: one response shape, and no stack traces or SQL errors leak out. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- Express spots error handlers by their 4 parameters
export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof ZodError) {
    res.status(400).json({
      error: { message: err.issues[0]?.message ?? 'Invalid request' },
    });
    return;
  }
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: { message: err.message } });
    return;
  }
  if (isClientError(err)) {
    const message =
      err.type === 'entity.parse.failed'
        ? 'Malformed JSON body'
        : err.type === 'entity.too.large'
          ? 'File is larger than the 20 MB limit'
          : err.message;
    res.status(err.status).json({ error: { message } });
    return;
  }
  console.error(err);
  res.status(500).json({ error: { message: 'Internal server error' } });
};

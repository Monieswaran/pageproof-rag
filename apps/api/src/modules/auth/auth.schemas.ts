import { z } from 'zod';

// Stored emails must be lowercase (users.email CHECK constraint).
const email = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email('Enter a valid email address').max(320));

export const signupSchema = z.object({
  email,
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    // bcrypt ignores everything after 72 bytes, so reject rather than silently truncate
    .refine(
      (p) => Buffer.byteLength(p, 'utf8') <= 72,
      'Password must be at most 72 bytes',
    ),
});

// No length rules on login: a wrong password gets the generic 401, not a hint.
export const loginSchema = z.object({
  email,
  password: z.string().min(1, 'Enter your password').max(1024),
});

import type { Metadata } from 'next';
import { AuthForm } from '../auth-form';

export const metadata: Metadata = { title: 'Log in — ViralLens' };

export default function LoginPage() {
  return <AuthForm mode="login" />;
}

import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = readFileSync(join(import.meta.dir, 'auth-gate.tsx'), 'utf8');

test('/register/:exchange is mounted in the signed-out routes', () => {
  const signedOut = src.slice(src.indexOf('function SignedOutRoutes'));
  const body = signedOut.slice(0, signedOut.indexOf('</Routes>'));
  expect(body).toContain("path='/register/:exchange'");
  expect(body).toContain('<RegisterRedirectPage />');
});

test('the signed-out route and the signed-in route use the same page component', () => {
  const app = readFileSync(join(import.meta.dir, '../App.tsx'), 'utf8');
  expect(app).toContain("path='/register/:exchange'");
  expect(app).toContain('<RegisterRedirectPage />');
});

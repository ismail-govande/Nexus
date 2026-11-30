import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Tests never touch the live Supabase project: local auth by default; Supabase-mode tests inject a fake gateway.
  test: { include: ['tests/**/*.test.ts'], environment: 'node', testTimeout: 20000, pool: 'forks', fileParallelism: false, env: { NEXUS_AUTH_PROVIDER: 'local' } },
});

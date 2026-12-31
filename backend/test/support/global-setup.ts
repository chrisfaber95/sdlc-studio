import type { TestProject } from 'vitest/node';
import { ThrowawayPostgres } from './throwaway-postgres.ts';

declare module 'vitest' {
  interface ProvidedContext {
    pgSocketDir: string;
  }
}

/** One PostgreSQL server for the whole run; every test makes its own database on it. */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const server = await ThrowawayPostgres.start();
  project.provide('pgSocketDir', server.socketDir);
  return () => server.stop();
}

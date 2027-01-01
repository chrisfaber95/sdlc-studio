import type { PoolConfig } from 'pg';
import { inject } from 'vitest';
import { createPool } from '../../src/db/pool.ts';
import { Store } from '../../src/db/store.ts';
import { createDatabase } from './throwaway-postgres.ts';

export const newDatabase = (): Promise<PoolConfig> => createDatabase(inject('pgSocketDir'));

export const openStore = (database: PoolConfig): Promise<Store> => Store.open(createPool(database));

/** A store on an empty database of its own. Close it after the test. */
export const newStore = async (): Promise<Store> => openStore(await newDatabase());

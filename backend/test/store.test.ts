import type { PoolConfig } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ARTIFACT_KINDS, STACKS, STAGES, TIERS } from '../src/db/model.ts';
import { createPool } from '../src/db/pool.ts';
import type { Store } from '../src/db/store.ts';
import { newDatabase, openStore } from './support/database.ts';

let database: PoolConfig;
let store: Store;
beforeEach(async () => {
  database = await newDatabase();
  store = await openStore(database);
});
afterEach(() => store.close());

describe('projects', () => {
  it('creates a project in stage ideate, not an example by default', async () => {
    const p = await store.createProject({ title: 'Habit tracker', stack: 'go' });
    expect(p).toMatchObject({ title: 'Habit tracker', stack: 'go', stage: 'ideate', isExample: false });
  });

  it('persists a stage move', async () => {
    const p = await store.createProject({ title: 'A', stack: 'rust' });
    await store.updateProject(p.id, { stage: 'design' });
    expect((await store.getProject(p.id))?.stage).toBe('design');
  });

  it('rejects an unknown stack or stage at the database level', async () => {
    await expect(store.createProject({ title: 'A', stack: 'cobol' as never })).rejects.toThrow();
    const p = await store.createProject({ title: 'A', stack: 'vue' });
    await expect(store.updateProject(p.id, { stage: 'nope' as never })).rejects.toThrow();
  });

  it('lists only examples when asked', async () => {
    await store.createProject({ title: 'private', stack: 'go' });
    await store.createProject({ title: 'demo', stack: 'go', isExample: true });
    expect((await store.listProjects({ examplesOnly: true })).map((p) => p.title)).toEqual(['demo']);
    expect(await store.listProjects()).toHaveLength(2);
  });

  it('returns undefined when updating a missing project', async () => {
    expect(await store.updateProject(99, { stage: 'spec' })).toBeUndefined();
  });
});

describe('artifacts', () => {
  const add = (projectId: number, content: string, prompt?: string) =>
    store.addArtifact({ projectId, kind: 'requirements', content, prompt: prompt ?? null, tier: 'local' });

  it('adds versions instead of overwriting, per kind', async () => {
    const p = await store.createProject({ title: 'A', stack: 'python' });
    expect((await add(p.id, 'v1')).version).toBe(1);
    expect((await add(p.id, 'v2', 'more detail')).version).toBe(2);
    expect((await store.addArtifact({ projectId: p.id, kind: 'idea', content: 'i', tier: 'claude' })).version).toBe(1);
    expect((await store.listArtifacts(p.id, 'requirements')).map((a) => a.content)).toEqual(['v1', 'v2']);
    expect(await store.latestArtifact(p.id, 'requirements')).toMatchObject({ version: 2, prompt: 'more detail' });
  });

  it('records the tier that made each version', async () => {
    const p = await store.createProject({ title: 'A', stack: 'python' });
    await store.addArtifact({ projectId: p.id, kind: 'architecture', content: 'x', tier: 'claude' });
    expect((await store.latestArtifact(p.id, 'architecture'))?.tier).toBe('claude');
    await expect(store.addArtifact({ projectId: p.id, kind: 'architecture', content: 'x', tier: 'gpt' as never })).rejects.toThrow();
  });

  it('refuses to update or delete a stored artifact, even with raw SQL', async () => {
    const p = await store.createProject({ title: 'A', stack: 'python' });
    await store.addArtifact({ projectId: p.id, kind: 'idea', content: 'v1', tier: 'local' });
    const raw = createPool(database);
    await expect(raw.query("UPDATE artifacts SET content = 'changed'")).rejects.toThrow(/immutable/);
    await expect(raw.query('DELETE FROM artifacts')).rejects.toThrow(/immutable/);
    await expect(raw.query('TRUNCATE artifacts')).rejects.toThrow(/immutable/);
    await raw.end();
    expect((await store.latestArtifact(p.id, 'idea'))?.content).toBe('v1');
  });

  it('keeps earlier versions when an insert fails', async () => {
    const p = await store.createProject({ title: 'A', stack: 'python' });
    await add(p.id, 'v1');
    await expect(store.addArtifact({ projectId: 999, kind: 'idea', content: 'x', tier: 'local' })).rejects.toThrow();
    expect(await store.listArtifacts(p.id)).toHaveLength(1);
  });

  it('returns undefined for a kind with no artifact yet', async () => {
    const p = await store.createProject({ title: 'A', stack: 'python' });
    expect(await store.latestArtifact(p.id, 'scaffold')).toBeUndefined();
  });

  it('numbers versions that are added at the same time one by one', async () => {
    const p = await store.createProject({ title: 'A', stack: 'python' });
    const added = await Promise.all(Array.from({ length: 10 }, (_, i) => add(p.id, `v${i}`)));
    expect(added.map((a) => a.version).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('gives the latest version of every kind', async () => {
    const p = await store.createProject({ title: 'A', stack: 'python' });
    await add(p.id, 'v1');
    await add(p.id, 'v2');
    await store.addArtifact({ projectId: p.id, kind: 'idea', content: 'i', tier: 'claude' });
    expect((await store.latestArtifacts(p.id)).map((a) => [a.kind, a.version])).toEqual([['idea', 1], ['requirements', 2]]);
  });
});

it('accepts every value of the model at the database level', async () => {
  for (const stack of STACKS) await store.createProject({ title: 'A', stack });
  const p = await store.createProject({ title: 'A', stack: 'go' });
  for (const stage of STAGES) expect((await store.updateProject(p.id, { stage }))?.stage).toBe(stage);
  for (const kind of ARTIFACT_KINDS) {
    for (const tier of TIERS) await store.addArtifact({ projectId: p.id, kind, content: 'x', tier });
  }
  expect(await store.listArtifacts(p.id)).toHaveLength(ARTIFACT_KINDS.length * TIERS.length);
});

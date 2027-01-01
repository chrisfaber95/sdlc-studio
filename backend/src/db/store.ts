import type pg from 'pg';
import { migrate } from './migrate.ts';
import type { Artifact, ArtifactKind, Project, Stack, Stage, Tier } from './model.ts';
import { inTransaction } from './pool.ts';

interface ProjectRow {
  id: number;
  title: string;
  stack: Stack;
  stage: Stage;
  is_example: boolean;
  repo_url: string | null;
  created_at: Date;
  updated_at: Date;
}

interface ArtifactRow {
  id: number;
  project_id: number;
  kind: ArtifactKind;
  version: number;
  content: string;
  prompt: string | null;
  tier: Tier;
  created_at: Date;
}

const toProject = (r: ProjectRow): Project => ({
  id: r.id,
  title: r.title,
  stack: r.stack,
  stage: r.stage,
  isExample: r.is_example,
  repoUrl: r.repo_url,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
});

const toArtifact = (r: ArtifactRow): Artifact => ({
  id: r.id,
  projectId: r.project_id,
  kind: r.kind,
  version: r.version,
  content: r.content,
  prompt: r.prompt,
  tier: r.tier,
  createdAt: r.created_at.toISOString(),
});

const MAX_ID = 2 ** 31 - 1;
/** PostgreSQL gives an error for an id that is not an integer; to a caller it is simply an id that does not exist. */
const isId = (id: number): boolean => Number.isInteger(id) && id > 0 && id <= MAX_ID;

export interface NewProject {
  title: string;
  stack: Stack;
  stage?: Stage;
  isExample?: boolean;
}

export interface NewArtifact {
  projectId: number;
  kind: ArtifactKind;
  content: string;
  prompt?: string | null;
  tier: Tier;
}

export class Store {
  readonly #pool: pg.Pool;
  readonly #now: () => Date;

  constructor(pool: pg.Pool, now: () => Date = () => new Date()) {
    this.#pool = pool;
    this.#now = now;
  }

  /** Brings the database up to date and gives a store on it. */
  static async open(pool: pg.Pool, now?: () => Date): Promise<Store> {
    await migrate(pool);
    return new Store(pool, now);
  }

  async close(): Promise<void> {
    await this.#pool.end();
  }

  async #projects(sql: string, values: unknown[] = []): Promise<Project[]> {
    return (await this.#pool.query<ProjectRow>(sql, values)).rows.map(toProject);
  }

  async #artifacts(sql: string, values: unknown[]): Promise<Artifact[]> {
    return (await this.#pool.query<ArtifactRow>(sql, values)).rows.map(toArtifact);
  }

  async createProject(input: NewProject): Promise<Project> {
    const [project] = await this.#projects(
      `INSERT INTO projects (title, stack, stage, is_example, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $5) RETURNING *`,
      [input.title, input.stack, input.stage ?? 'ideate', input.isExample ?? false, this.#now()],
    );
    return project!;
  }

  async getProject(id: number): Promise<Project | undefined> {
    if (!isId(id)) return undefined;
    return (await this.#projects('SELECT * FROM projects WHERE id = $1', [id]))[0];
  }

  async listProjects(opts: { examplesOnly?: boolean } = {}): Promise<Project[]> {
    return this.#projects(`SELECT * FROM projects ${opts.examplesOnly ? 'WHERE is_example' : ''} ORDER BY id`);
  }

  async updateProject(
    id: number,
    patch: { title?: string; stage?: Stage; isExample?: boolean },
  ): Promise<Project | undefined> {
    const [project] = await this.#projects(
      `UPDATE projects SET title = COALESCE($2, title), stage = COALESCE($3, stage),
         is_example = COALESCE($4, is_example), updated_at = $5
       WHERE id = $1 RETURNING *`,
      [id, patch.title, patch.stage, patch.isExample, this.#now()],
    );
    return project;
  }

  async setRepoUrl(id: number, repoUrl: string): Promise<Project | undefined> {
    const [project] = await this.#projects(
      'UPDATE projects SET repo_url = $2, updated_at = $3 WHERE id = $1 RETURNING *',
      [id, repoUrl, this.#now()],
    );
    return project;
  }

  /** Appends a new version of an artifact. Earlier versions are never touched. */
  async addArtifact(input: NewArtifact): Promise<Artifact> {
    return inTransaction(this.#pool, async (client) => {
      // Locks the project, so that two versions added at the same time get their own number.
      await client.query('SELECT id FROM projects WHERE id = $1 FOR UPDATE', [input.projectId]);
      const { rows } = await client.query<ArtifactRow>(
        `INSERT INTO artifacts (project_id, kind, version, content, prompt, tier, created_at)
         SELECT $1, $2, COALESCE(MAX(version), 0) + 1, $3, $4, $5, $6::timestamptz FROM artifacts WHERE project_id = $1 AND kind = $2
         RETURNING *`,
        [input.projectId, input.kind, input.content, input.prompt ?? null, input.tier, this.#now()],
      );
      return toArtifact(rows[0]!);
    });
  }

  /** All versions, oldest first. */
  async listArtifacts(projectId: number, kind?: ArtifactKind): Promise<Artifact[]> {
    return this.#artifacts(
      `SELECT * FROM artifacts WHERE project_id = $1 ${kind ? 'AND kind = $2' : ''} ORDER BY kind, version`,
      kind ? [projectId, kind] : [projectId],
    );
  }

  async latestArtifact(projectId: number, kind: ArtifactKind): Promise<Artifact | undefined> {
    const [artifact] = await this.#artifacts(
      'SELECT * FROM artifacts WHERE project_id = $1 AND kind = $2 ORDER BY version DESC LIMIT 1',
      [projectId, kind],
    );
    return artifact;
  }

  /** The latest version of every kind, all read at the same moment. */
  async latestArtifacts(projectId: number): Promise<Artifact[]> {
    return this.#artifacts(
      'SELECT DISTINCT ON (kind) * FROM artifacts WHERE project_id = $1 ORDER BY kind, version DESC',
      [projectId],
    );
  }
}

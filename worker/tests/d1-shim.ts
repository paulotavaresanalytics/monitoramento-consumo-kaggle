import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

/** Banco SQLite em memória com a interface mínima do D1, para testar as consultas de verdade. */
class Statement {
  constructor(
    private readonly db: DatabaseSync,
    readonly sql: string,
    readonly params: SQLInputValue[] = [],
  ) {}

  bind(...params: unknown[]): Statement {
    return new Statement(this.db, this.sql, params as SQLInputValue[]);
  }

  private isQuery(): boolean {
    return /^\s*(select|with)\b/i.test(this.sql);
  }

  execute(): { results: unknown[]; success: true } {
    const stmt = this.db.prepare(this.sql);
    if (this.isQuery()) return { results: stmt.all(...this.params), success: true };
    stmt.run(...this.params);
    return { results: [], success: true };
  }

  async run() {
    return this.execute();
  }
  async all() {
    return this.execute();
  }
  async first<T>(): Promise<T | null> {
    return (this.execute().results[0] as T | undefined) ?? null;
  }
}

export function createDb(): D1Database {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../schema.sql', import.meta.url).pathname, 'utf8'));
  const db = {
    prepare: (sql: string) => new Statement(sqlite, sql),
    async batch(statements: Statement[]) {
      sqlite.exec('BEGIN');
      try {
        const out = statements.map((s) => s.execute());
        sqlite.exec('COMMIT');
        return out;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
    raw: sqlite,
  };
  return db as unknown as D1Database;
}

export const rawOf = (db: D1Database): DatabaseSync => (db as unknown as { raw: DatabaseSync }).raw;

declare module 'bun:sqlite' {
  export type SQLiteStatement<T = unknown> = {
    all: (...params: unknown[]) => T[];
    get: (...params: unknown[]) => T | null;
    run: (...params: unknown[]) => { changes: number; lastInsertRowid: number };
  };

  export class Database {
    constructor(filename?: string, options?: { create?: boolean; readonly?: boolean });
    run(sql: string, ...params: unknown[]): void;
    query<T = unknown>(sql: string): SQLiteStatement<T>;
    transaction<TArgs extends unknown[], TResult>(
      fn: (...args: TArgs) => TResult
    ): (...args: TArgs) => TResult;
    close(): void;
  }
}

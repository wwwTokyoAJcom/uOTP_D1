import { DatabaseError } from '../utils/errors';

/** Wraps D1 calls so any driver/network failure surfaces as DatabaseError (→ 503, fail closed). */
export async function guardDb<T>(op: () => Promise<T>): Promise<T> {
  try {
    return await op();
  } catch (error) {
    throw new DatabaseError(error);
  }
}

export function first<T>(stmt: D1PreparedStatement): Promise<T | null> {
  return guardDb(() => stmt.first<T>());
}

export async function all<T>(stmt: D1PreparedStatement): Promise<T[]> {
  const result = await guardDb(() => stmt.all<T>());
  return result.results;
}

export function run(stmt: D1PreparedStatement): Promise<D1Result> {
  return guardDb(() => stmt.run());
}

export function batch(db: D1Database, stmts: D1PreparedStatement[]): Promise<D1Result[]> {
  return guardDb(() => db.batch(stmts));
}

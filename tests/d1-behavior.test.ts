/**
 * M1.6 spike: pins down the D1 semantics the design in docs/development-plan.md §1 relies on.
 * If any of these fail after a D1/miniflare upgrade, the atomicity design must be revisited.
 */
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';

const now = 1_700_000_000;

async function seed() {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM recovery_codes'),
    env.DB.prepare('DELETE FROM totp_credentials'),
    env.DB.prepare('DELETE FROM auth_logs'),
    env.DB.prepare('DELETE FROM projects'),
    env.DB.prepare(
      "INSERT INTO projects (id,name,issuer,status,created_at,updated_at) VALUES ('p1','P','I','ACTIVE',?1,?1)",
    ).bind(now),
    env.DB.prepare(
      `INSERT INTO totp_credentials (id,project_id,user_id,encrypted_secret,encryption_iv,status,created_at,updated_at)
       VALUES ('c1','p1','u1','x','y','ACTIVE',?1,?1)`,
    ).bind(now),
  ]);
}

describe('D1 behaviour assumptions', () => {
  beforeEach(seed);

  it('batch() rolls back every statement when one statement errors', async () => {
    await expect(
      env.DB.batch([
        env.DB.prepare("UPDATE totp_credentials SET last_used_step = 5 WHERE id = 'c1'"),
        env.DB.prepare("INSERT INTO projects (id,name,issuer,created_at,updated_at) VALUES ('p1','dup','I',1,1)"),
      ]),
    ).rejects.toThrow();
    const row = await env.DB.prepare("SELECT last_used_step FROM totp_credentials WHERE id='c1'").first<{ last_used_step: number }>();
    expect(row?.last_used_step).toBe(-1);
  });

  it('a 0-row conditional UPDATE does NOT abort the batch (why the request-id guard exists)', async () => {
    const res = await env.DB.batch([
      env.DB.prepare("UPDATE totp_credentials SET last_used_step = 5 WHERE id = 'c1' AND version = 999"),
      env.DB.prepare(
        "INSERT INTO auth_logs (id,project_id,event,result,request_id,created_at) VALUES ('l1','p1','VERIFY','SUCCESS','r',1)",
      ),
    ]);
    expect(res[0]!.meta.changes).toBe(0);
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM auth_logs').first<number>('n');
    expect(n).toBe(1);
  });

  it('INSERT ... SELECT WHERE EXISTS(last_request_id) is skipped when the guard UPDATE missed', async () => {
    const guarded = (req: string, ver: number) => [
      env.DB.prepare("UPDATE totp_credentials SET last_request_id = ?1, version = version + 1 WHERE id='c1' AND version = ?2").bind(req, ver),
      env.DB.prepare(
        `INSERT INTO auth_logs (id,project_id,event,result,request_id,created_at)
         SELECT ?1,'p1','VERIFY','SUCCESS',?2,1
         WHERE EXISTS (SELECT 1 FROM totp_credentials WHERE id='c1' AND last_request_id = ?2)`,
      ).bind(`log-${req}`, req),
    ];
    const miss = await env.DB.batch(guarded('req-a', 42));
    expect(miss[0]!.meta.changes).toBe(0);
    expect(miss[1]!.meta.changes).toBe(0);
    const hit = await env.DB.batch(guarded('req-b', 1));
    expect(hit[0]!.meta.changes).toBe(1);
    expect(hit[1]!.meta.changes).toBe(1);
  });

  it('supports UPDATE ... RETURNING', async () => {
    const row = await env.DB.prepare(
      "UPDATE totp_credentials SET failed_attempts = failed_attempts + 1 WHERE id='c1' RETURNING failed_attempts",
    ).first<{ failed_attempts: number }>();
    expect(row?.failed_attempts).toBe(1);
  });

  it('partial unique indexes allow one ACTIVE and one PENDING per user, not two of either', async () => {
    const ins = (id: string, status: string) =>
      env.DB.prepare(
        `INSERT INTO totp_credentials (id,project_id,user_id,encrypted_secret,encryption_iv,status,created_at,updated_at)
         VALUES (?1,'p1','u1','x','y',?2,1,1)`,
      ).bind(id, status);
    await ins('c2', 'PENDING').run();
    await expect(ins('c3', 'PENDING').run()).rejects.toThrow();
    await expect(ins('c4', 'ACTIVE').run()).rejects.toThrow();
  });

  it('enforces foreign keys and ON DELETE CASCADE', async () => {
    await env.DB.prepare("INSERT INTO recovery_codes (id,credential_id,code_hash,created_at) VALUES ('r1','c1','h',1)").run();
    await env.DB.prepare("DELETE FROM totp_credentials WHERE id='c1'").run();
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM recovery_codes').first<number>('n');
    expect(n).toBe(0);
    await expect(
      env.DB.prepare("INSERT INTO recovery_codes (id,credential_id,code_hash,created_at) VALUES ('r2','nope','h',1)").run(),
    ).rejects.toThrow();
  });

  it('SET expressions see pre-update values (lock CASE relies on this)', async () => {
    await env.DB.prepare("UPDATE totp_credentials SET failed_attempts = 4 WHERE id='c1'").run();
    const row = await env.DB.prepare(
      `UPDATE totp_credentials
       SET failed_attempts = failed_attempts + 1,
           locked_until = CASE WHEN failed_attempts + 1 >= 5 THEN 100 ELSE NULL END
       WHERE id='c1' RETURNING failed_attempts, locked_until`,
    ).first<{ failed_attempts: number; locked_until: number | null }>();
    expect(row).toEqual({ failed_attempts: 5, locked_until: 100 });
  });

  it('DELETE ... WHERE id IN (SELECT ... LIMIT n) deletes in bounded batches', async () => {
    const stmts = Array.from({ length: 7 }, (_, i) =>
      env.DB.prepare("INSERT INTO auth_logs (id,project_id,event,result,request_id,created_at) VALUES (?1,'p1','E','S','r',1)").bind(`x${i}`),
    );
    await env.DB.batch(stmts);
    const r = await env.DB.prepare('DELETE FROM auth_logs WHERE id IN (SELECT id FROM auth_logs WHERE created_at < 10 LIMIT 5)').run();
    expect(r.meta.changes).toBe(5);
  });
});

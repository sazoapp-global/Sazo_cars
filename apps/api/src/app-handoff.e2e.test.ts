// Logging in on the website opens the garage or inspector app already signed in (5 Dec 2026): a one-time code for
// the signed-in person, swapped by the app for its own session. Works once, within a minute.
import { execFileSync } from 'node:child_process';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { INestApplication } from '@nestjs/common';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { signInWithCode } from './test-auth.js';

const base = process.env.TEST_DATABASE_URL;
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

describe.skipIf(!base)('app handoff (e2e)', () => {
  const dbName = `sazo_hand_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const url = new URL(base!);
  url.pathname = `/${dbName}`;
  const evidenceDir = path.join(os.tmpdir(), dbName);
  const admin = new pg.Client({ connectionString: base });
  let db: pg.Client;
  let app: INestApplication;
  let http: ReturnType<typeof request>;

  beforeAll(async () => {
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    execFileSync('node', [path.join(repoRoot, 'db/migrate.mjs')], { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: 'pipe' });
    db = new pg.Client({ connectionString: url.toString() });
    await db.connect();
    app = await createApp(loadConfig({ ...process.env, NODE_ENV: 'test', DATABASE_URL: url.toString(), EVIDENCE_DIR: evidenceDir }));
    await app.init();
    http = request(app.getHttpServer());
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await db?.end();
    await admin.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1`, [dbName]);
    await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin.end();
    await rm(evidenceDir, { recursive: true, force: true });
  });

  it('a signed-in person gets a code that opens a new session once, and only within a minute', async () => {
    await http.post('/v1/auth/handoff').expect(401);
    const web = await signInWithCode(app, http, '+256772830001', 'Sarah Nambi');
    const { code } = (await http.post('/v1/auth/handoff').set({ Authorization: `Bearer ${web}` }).expect(201)).body;
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await db.query(`SELECT count(*)::int AS n FROM iam.app_handoffs WHERE code_hash = $1`, [code])).rows[0].n).toBe(0); // only the hash is kept
    const r = (await http.post('/v1/auth/handoff/redeem').send({ code }).expect(200)).body;
    expect(r).toMatchObject({ status: 'signed_in', created: false });
    const me = (await http.get('/v1/me').set({ Authorization: `Bearer ${r.accessToken}` }).expect(200)).body;
    expect(me.displayName).toBe('Nambi Sarah');
    expect((await http.post('/v1/auth/handoff/redeem').send({ code }).expect(401)).body.code).toBe('invalid_token'); // once only
    const late = (await http.post('/v1/auth/handoff').set({ Authorization: `Bearer ${web}` }).expect(201)).body.code;
    await db.query(`UPDATE iam.app_handoffs SET expires_at = now() - interval '1 second' WHERE used_at IS NULL`);
    expect((await http.post('/v1/auth/handoff/redeem').send({ code: late }).expect(401)).body.code).toBe('invalid_token');
    expect((await db.query(`SELECT count(*)::int AS n FROM iam.login_attempts WHERE method = 'app_handoff' AND success`)).rows[0].n).toBe(1);
  });
});

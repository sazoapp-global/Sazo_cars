// npm run seed:finance -w @sazo/api: add the demo finance officer (D-194) to a DEVELOPMENT database that already has
// the demo data from before the Finance role existed. Sarah Lubega joins Kisementi Motors as Finance, through the
// real API routes, with the same demo password as every other demo account. Safe to run again. Refuses production.
import 'reflect-metadata';
import request from 'supertest';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { AuthService, IamService } from '../modules/iam/index.js';
import { ConsoleEmailSender } from '../modules/notify/index.js';
import { signInWithCode } from '../test-auth.js';
import type pg from 'pg';
import { DB_POOL } from '../platform/tokens.js';

const PASSWORD = 'sazo-demo-2026';
const MANAGER = '+256700200001';
/** +256700200003 is Brian Ssali's (the dealer waiting for approval); an earlier version of this script used it by mistake. */
const WRONG_PHONE = '+256700200003';
const FINANCE = { phone: '+256700200004', name: 'Sarah Lubega', email: 'sarah.lubega@demo.sazo.test' };
if (loadConfig().NODE_ENV === 'production') throw new Error('Refusing to add demo accounts in production');

const app = await createApp(loadConfig({ ...process.env, NODE_ENV: 'development' }));
await app.listen(0, '127.0.0.1');
const http = request(app.getHttpServer());
const iam = app.get(IamService, { strict: false });
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
async function call(req: request.Test, ok = [200, 201, 202, 204]) {
  const res = await req;
  if (!ok.includes(res.status)) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res;
}

try {
  const managerId = await iam.userIdByPhone(MANAGER);
  if (!managerId) throw new Error('No demo data here yet. Run npm run seed:demo -w @sazo/api instead: it adds the finance officer too.');
  const manager = (await app.get(AuthService, { strict: false }).issueTokens(managerId)).accessToken;
  const orgs = (await call(http.get('/v1/me/organisations').set(bearer(manager)))).body as { id: string; tradingName: string | null }[];
  const dealer = orgs.find((o) => o.tradingName === 'Kisementi Motors');
  if (!dealer) throw new Error('Kisementi Motors was not found in this database.');
  const pool = app.get<pg.Pool>(DB_POOL, { strict: false });
  // Undo the earlier mistake: Brian Ssali was made Finance at Kisementi Motors because he has that number.
  const brian = await iam.userIdByPhone(WRONG_PHONE);
  if (brian) {
    const undone = await pool.query(
      `UPDATE iam.memberships m SET status = 'removed' FROM iam.roles r WHERE r.id = m.role_id AND r.code = 'org_finance' AND m.user_id = $1 AND m.organisation_id = $2 AND m.status <> 'removed'`,
      [brian, dealer.id]);
    if (undone.rowCount) console.log('Brian Ssali is no longer Finance at Kisementi Motors (he was added by mistake). His own business is unchanged.');
  }
  const financeId = await iam.userIdByPhone(FINANCE.phone);
  const member = financeId && (await pool.query(`SELECT 1 FROM iam.memberships WHERE user_id = $1 AND organisation_id = $2 AND status = 'active'`, [financeId, dealer.id])).rowCount;
  if (!member) {
    await call(http.post('/v1/garage/staff').set({ ...bearer(manager), 'X-Organisation-Id': dealer.id }).send({ phone: FINANCE.phone, displayName: FINANCE.name, role: 'org_finance' }));
  }
  // Finish the profile as staff do at their first log-in: details, a confirmed email and the demo password.
  const done = financeId && (await pool.query(`SELECT 1 FROM iam.auth_identities WHERE user_id = $1 AND provider = 'password'`, [financeId])).rowCount;
  if (!done) {
    const token = await signInWithCode(app, http, FINANCE.phone);
    await call(http.put('/v1/me/details').set(bearer(token)).send({ surname: 'Lubega', firstName: 'Sarah', gender: 'female', dateOfBirth: '1990-03-15' }), [200, 204, 409]);
    await call(http.post('/v1/me/email').set(bearer(token)).send({ email: FINANCE.email }));
    const text = app.get(ConsoleEmailSender, { strict: false }).latest(FINANCE.email)!.text;
    await call(http.post('/v1/auth/email/verify').send({ token: text.match(/token=([A-Za-z0-9_-]+)/)![1] }));
    await call(http.put('/v1/me/password').set(bearer(token)).send({ newPassword: PASSWORD }));
  }
  console.log(member && done ? `${FINANCE.name} is already set up as Finance at Kisementi Motors.` : `${FINANCE.name} is set up as Finance at Kisementi Motors.`);
  console.log(`  Email ${FINANCE.email}  ·  phone ${FINANCE.phone}  ·  password ${PASSWORD}`);
} finally {
  await app.close();
}

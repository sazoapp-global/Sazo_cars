// Buyer savings with a dealer (D-194): a saving for a car (held for the saver) or an amount; any amount, any time;
// receipts and progress messages by SMS and WhatsApp; a refund is always everything saved; on reaching the goal the
// saving pays the deposit of an instalment sale. A Finance role sees and records all the money; salespeople do not
// see savings. The dashboard's Today view lists the people to call.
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
import { kampalaToday } from './modules/dealer/payments.service.js';
import { AuthService, IamService } from './modules/iam/index.js';
import { ConsoleSmsSender } from './modules/notify/index.js';
import { ConsoleWhatsAppSender } from './modules/notify/whatsapp.js';
import { approveOrg, signInWithCode } from './test-auth.js';

const base = process.env.TEST_DATABASE_URL;
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

describe.skipIf(!base)('dealer savings (e2e)', () => {
  const dbName = `sazo_dsav_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const url = new URL(base!);
  url.pathname = `/${dbName}`;
  const evidenceDir = path.join(os.tmpdir(), dbName);
  const admin = new pg.Client({ connectionString: base });
  let db: pg.Client;
  let app: INestApplication;
  let http: ReturnType<typeof request>;
  let manager: string;
  let sales: string;
  let finance: string;
  let orgId: string;
  const cars: Record<string, string> = {};
  const today = kampalaToday();
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const as = (t: string) => ({ ...bearer(t), 'X-Organisation-Id': orgId });
  const sms = () => app.get(ConsoleSmsSender, { strict: false });
  const wa = () => app.get(ConsoleWhatsAppSender, { strict: false });

  beforeAll(async () => {
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    execFileSync('node', [path.join(repoRoot, 'db/migrate.mjs')], { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: 'pipe' });
    db = new pg.Client({ connectionString: url.toString() });
    await db.connect();
    app = await createApp(loadConfig({ ...process.env, NODE_ENV: 'test', DATABASE_URL: url.toString(), EVIDENCE_DIR: evidenceDir }));
    await app.init();
    http = request(app.getHttpServer());
    const adminId = await app.get(IamService).ensureUser('+256700000982', 'Test Admin', 'sazo_admin');
    const adminToken = (await app.get(AuthService).issueTokens(adminId)).accessToken;
    manager = await signInWithCode(app, http, '+256772820001', 'Joseph Manager');
    orgId = (await http.post('/v1/organisations').set(bearer(manager)).send({ type: 'dealer', legalName: 'Kisementi Motors Ltd', tradingName: 'Kisementi Motors' }).expect(201)).body.id;
    await approveOrg(app, http, adminToken, orgId, 'Yard visited');
    await http.post('/v1/garage/staff').set(as(manager)).send({ phone: '+256772820002', displayName: 'Ruth Sales', role: 'org_staff' }).expect(201);
    await http.post('/v1/garage/staff').set(as(manager)).send({ phone: '+256772820003', displayName: 'Sarah Finance', role: 'org_finance' }).expect(201);
    sales = await signInWithCode(app, http, '+256772820002');
    finance = await signInWithCode(app, http, '+256772820003');
    for (const [k, chassis, model, price] of [['harrier', 'ZSU60-0888001', 'Harrier', 41_000_000], ['forester', 'SJ5-0888002', 'Forester', 30_000_000], ['fit', 'GP5-0888003', 'Fit', 24_000_000]] as const) {
      cars[k] = (await http.post('/v1/dealer/stock').set(as(manager)).send({ chassisNumber: chassis, askingPriceUgx: price, details: { make: k === 'forester' ? 'Subaru' : k === 'fit' ? 'Honda' : 'Toyota', model } }).expect(201)).body.stockId;
    }
    await http.put('/v1/dealer/settings').set(as(manager)).send({ stockAgeAlertDays: [90], leadProtectionDays: 30, minSavingOpenUgx: 500_000 }).expect(200);
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    await db?.end();
    await admin.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1`, [dbName]);
    await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin.end();
    await rm(evidenceDir, { recursive: true, force: true });
  });

  const start = (o: Record<string, unknown> = {}) => ({
    saver: { name: 'nansubuga grace', phone: '+256772820101', nin: 'cf90012345abcd' }, stockItemId: cars.harrier, goalKind: 'deposit', goalUgx: 16_000_000,
    channels: 'both', first: { amountUgx: 4_000_000, method: 'mtn_momo', paidOn: today, reference: 'MP123' }, ...o,
  });
  let grace = '';

  it('finance starts a saving for a car: the car is held, the saver gets a receipt by SMS and WhatsApp', async () => {
    // Salespeople do not see savings; the business asks for at least UGX 500,000 to open one.
    expect((await http.post('/v1/dealer/savings').set(as(sales)).send(start()).expect(403)).body.code).toBe('forbidden');
    expect((await http.post('/v1/dealer/savings').set(as(finance)).send(start({ first: { amountUgx: 100_000, method: 'cash', paidOn: today } })).expect(400)).body.code).toBe('below_opening_amount');
    expect((await http.post('/v1/dealer/savings').set(as(finance)).send(start({ saver: { name: 'X Y', phone: '+256772820101', nin: '123' } })).expect(400)).body.code).toBe('invalid_request');
    const d = (await http.post('/v1/dealer/savings').set(as(finance)).send(start()).expect(201)).body;
    grace = d.savingId;
    expect(d).toMatchObject({ status: 'saving', state: 'saving', goalUgx: 16_000_000, savedUgx: 4_000_000, percent: 25, toGoUgx: 12_000_000,
      saver: { name: 'Nansubuga Grace', phone: '+256772820101', nin: 'CF90012345ABCD' }, car: { stockId: cars.harrier, name: 'Toyota Harrier' } });
    expect(d.entries).toEqual([expect.objectContaining({ kind: 'in', amountUgx: 4_000_000, receiptNo: 'R-0001', recordedBy: 'Sarah Finance', savedAfterUgx: 4_000_000 })]);
    expect(d.milestonesSent).toEqual([25]);
    expect(wa().latest('+256772820101')).toBe('Kisementi Motors: well done, you have saved 25% of your goal. UGX 4,000,000 of UGX 16,000,000 so far.');
    const texts = (await db.query(`SELECT channel, template_code FROM notify.outbound_messages WHERE related_id = $1 ORDER BY created_at, channel`, [grace])).rows;
    expect(texts.map((t) => `${t.template_code}:${t.channel}`).sort()).toEqual(['saving_milestone:sms', 'saving_milestone:whatsapp', 'saving_receipt:sms', 'saving_receipt:whatsapp']);
    // Held: off the brokers' list, cannot be sold or removed or held for someone else.
    expect((await http.post(`/v1/dealer/stock/${cars.harrier}/sold`).set(as(manager)).send({ salePriceUgx: 41_000_000, soldOn: today }).expect(409)).body.code).toBe('held_for_saver');
    expect((await http.post('/v1/dealer/savings').set(as(manager)).send(start({ saver: { name: 'Okello David', phone: '+256772820102', nin: 'CM90012345ABCD' } })).expect(409)).body.code).toBe('held_for_saver');
    expect((await http.get(`/v1/dealer/stock/${cars.harrier}`).set(as(manager)).expect(200)).body.reservedSavingId).toBe(grace);
  });

  it('money in, any amount; the goal reached is told once; the list shows it ready to buy', async () => {
    await http.post(`/v1/dealer/savings/${grace}/money`).set(as(manager)).send({ amountUgx: 50_000, method: 'cash', paidOn: today }).expect(201);
    expect(sms().latest('+256772820101')).toMatch(/^SAZO receipt R-0002: Kisementi Motors received UGX 50,000 for your savings\. Saved so far UGX 4,050,000 of your goal of UGX 16,000,000\. Thank you\.$/);
    await http.post(`/v1/dealer/savings/${grace}/money`).set(as(finance)).send({ amountUgx: 11_950_000, method: 'bank', paidOn: today }).expect(201);
    expect(sms().latest('+256772820101')).toBe('Kisementi Motors: you have reached your savings goal of UGX 16,000,000. Call Kisementi Motors to arrange your car.');
    const list = (await http.get('/v1/dealer/savings').set(as(finance)).expect(200)).body;
    expect(list.summary).toMatchObject({ savers: 1, heldUgx: 16_000_000, ready: 1, drifting: 0 });
    expect(list.items[0]).toMatchObject({ state: 'ready', percent: 100, savedUgx: 16_000_000 });
    expect((await http.get('/v1/dealer/savings').set(as(sales)).expect(403)).body.code).toBe('forbidden');
  });

  it('a saver who goes quiet for 30 days is drifting, and is on the Today calls', async () => {
    const d = (await http.post('/v1/dealer/savings').set(as(finance)).send(start({ saver: { name: 'Achieng Mary', phone: '+256772820103', nin: 'CF80012345ABCD' }, stockItemId: null, goalKind: 'full_price', goalUgx: 24_000_000, channels: 'sms', first: { amountUgx: 1_000_000, method: 'cash', paidOn: today } })).expect(201)).body;
    await db.query(`UPDATE dealer.savings SET created_at = now() - interval '40 days' WHERE id = $1`, [d.savingId]);
    await db.query(`ALTER TABLE dealer.saving_entries DISABLE TRIGGER trg_append_only`);
    await db.query(`UPDATE dealer.saving_entries SET paid_on = $2 WHERE saving_id = $1`, [d.savingId, addDays(today, -35)]);
    await db.query(`ALTER TABLE dealer.saving_entries ENABLE TRIGGER trg_append_only`);
    const t = (await http.get('/v1/dealer/today').set(as(manager)).expect(200)).body;
    expect(t.calls).toEqual([expect.objectContaining({ kind: 'drifting', savingId: d.savingId, name: 'Achieng Mary', days: 35, percent: 4 })]);
    expect(t.ready).toEqual([expect.objectContaining({ savingId: grace, name: 'Nansubuga Grace', goalKind: 'deposit', savedUgx: 16_000_000 })]);
    expect(t.headline).toEqual({ tracked: 2, onTrack: 1, toCall: 1 });
    expect(t.owed.savingsHeldUgx).toBe(17_000_000);
    expect((await http.get('/v1/dealer/today').set(as(sales)).expect(403)).body.code).toBe('forbidden');
    // A refund is always everything saved, with a reason; the saving closes.
    expect((await http.post(`/v1/dealer/savings/${d.savingId}/refund`).set(as(finance)).send({ method: 'cash' }).expect(400)).body.code).toBe('invalid_request');
    const r = (await http.post(`/v1/dealer/savings/${d.savingId}/refund`).set(as(finance)).send({ method: 'mtn_momo', reason: 'bought a car elsewhere' }).expect(201)).body;
    expect(sms().latest('+256772820103')).toBe(`SAZO receipt ${r.receiptNo}: Kisementi Motors paid back all your savings, UGX 1,000,000. Your saving is now closed.`);
    expect(wa().latest('+256772820103')).toBeUndefined(); // SMS only, as chosen
    const after = (await http.get(`/v1/dealer/savings/${d.savingId}`).set(as(manager)).expect(200)).body;
    expect(after).toMatchObject({ status: 'refunded', state: 'refunded', refundedUgx: 1_000_000 });
    expect(after.entries[0]).toMatchObject({ kind: 'refund', amountUgx: -1_000_000, reason: 'Bought a car elsewhere', savedAfterUgx: 0 });
    expect((await http.post(`/v1/dealer/savings/${d.savingId}/money`).set(as(finance)).send({ amountUgx: 1000, method: 'cash', paidOn: today }).expect(409)).body.code).toBe('saving_closed');
  });

  it('moving to another car frees the first; the saving pays the deposit of an instalment sale', async () => {
    await http.post(`/v1/dealer/savings/${grace}/car`).set(as(finance)).send({ stockItemId: cars.forester }).expect(204);
    expect((await http.get(`/v1/dealer/stock/${cars.harrier}`).set(as(manager)).expect(200)).body.reservedSavingId).toBeNull();
    expect((await http.post(`/v1/dealer/savings/${grace}/sell`).set(as(finance)).send({ salePriceUgx: 15_000_000 }).expect(400)).body.code).toBe('saving_invalid');
    expect((await http.post(`/v1/dealer/savings/${grace}/sell`).set(as(finance)).send({ salePriceUgx: 30_000_000 }).expect(400)).body.code).toBe('saving_invalid');
    const { planId } = (await http.post(`/v1/dealer/savings/${grace}/sell`).set(as(finance)).send({ salePriceUgx: 30_000_000, months: 7, firstDueOn: addDays(today, 30) }).expect(201)).body;
    const plan = (await http.get(`/v1/dealer/payments/${planId}`).set(as(finance)).expect(200)).body;
    expect(plan).toMatchObject({ kind: 'instalments', priceUgx: 30_000_000, depositUgx: 16_000_000, paidUgx: 16_000_000, balanceUgx: 14_000_000, buyer: { name: 'Nansubuga Grace', phone: '+256772820101' } });
    expect(plan.payments[0]).toMatchObject({ method: 'savings', amountUgx: 16_000_000 });
    const s = (await http.get(`/v1/dealer/savings/${grace}`).set(as(finance)).expect(200)).body;
    expect(s).toMatchObject({ status: 'sold', state: 'sold', planId, car: { stockId: cars.forester, status: 'sold' } });
    expect(s.entries[0]).toMatchObject({ kind: 'to_sale', amountUgx: -16_000_000, savedAfterUgx: 0 });
    // Money moved from savings is not counted again as received this month.
    expect((await http.get('/v1/dealer/payments').set(as(finance)).expect(200)).body.summary.receivedThisMonthUgx).toBe(0);
    // Finance sees every sale; a salesperson only their own.
    expect((await http.get('/v1/dealer/payments').set(as(sales)).expect(200)).body.items).toHaveLength(0);
  });
});

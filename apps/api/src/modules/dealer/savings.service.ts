// Buyer savings with a dealer (D-194). A buyer saves towards one of the dealer's cars, or an amount with the car
// chosen later; the goal is the deposit or the full price. Any amount, any time; no interest and no fees. A car saved
// for is held for the saver. A refund is always everything saved. On reaching the goal the saving becomes the sale:
// the saved money is the deposit (then instalments) or the whole price. Records only: the money stays with the dealer.
// Money in and out is never changed. Each entry has a receipt number, and the saver gets each receipt and progress
// message by SMS, WhatsApp or both.
import { Inject, Injectable, Logger } from '@nestjs/common';
import pg from 'pg';
import { withTx, type Sql } from '../../platform/sql.js';
import { DB_POOL } from '../../platform/tokens.js';
import { IamService, type Actor } from '../iam/index.js';
import { NotificationsService } from '../notify/index.js';
import { PartiesService } from '../obs/index.js';
import { VehicleRegistry } from '../vehicle/index.js';
import { DealerRepository } from './dealer.repository.js';
import { DealerError, DealerService } from './dealer.service.js';
import { PaymentsService, kampalaToday, type PayMethod } from './payments.service.js';

export type Channels = 'sms' | 'whatsapp' | 'both';
export type SavingState = 'saving' | 'ready' | 'drifting' | 'refunded' | 'sold';
/** No money in for this many days: the saver is drifting and worth a call. */
export const DRIFT_DAYS = 30;
const MILESTONES = [25, 50, 75, 100] as const;

interface SavingRow {
  id: string; organisationId: string; partyId: string; stockItemId: string | null; goalKind: 'deposit' | 'full_price'; goalUgx: number;
  hopedBy: string | null; channels: Channels; status: 'saving' | 'refunded' | 'sold'; planId: string | null; createdBy: string; createdAt: Date;
  closedAt: Date | null; startedOn: string;
}
interface EntryRow {
  id: string; savingId: string; kind: 'in' | 'refund' | 'to_sale'; amountUgx: number; method: PayMethod | null; paidOn: string; reference: string | null;
  reason: string | null; receiptNo: string; recordedBy: string; createdAt: Date;
}
const COLS = `id, organisation_id AS "organisationId", party_id AS "partyId", stock_item_id AS "stockItemId", goal_kind AS "goalKind",
  goal_ugx::float8 AS "goalUgx", to_char(hoped_by, 'YYYY-MM-DD') AS "hopedBy", channels, status, plan_id AS "planId", created_by_user_id AS "createdBy",
  created_at AS "createdAt", closed_at AS "closedAt", to_char((created_at AT TIME ZONE 'Africa/Kampala')::date, 'YYYY-MM-DD') AS "startedOn"`;
const ECOLS = `id, saving_id AS "savingId", kind, amount_ugx::float8 AS "amountUgx", method, to_char(paid_on, 'YYYY-MM-DD') AS "paidOn", reference, reason,
  receipt_no AS "receiptNo", recorded_by_user_id AS "recordedBy", created_at AS "createdAt"`;

const fmt = (n: number) => Math.round(n).toLocaleString('en-US');
const days = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

export interface NewSaving {
  saver: { name: string; phone: string; nin: string };
  stockItemId?: string | null;
  goalKind: 'deposit' | 'full_price';
  goalUgx: number;
  hopedBy?: string | null;
  channels: Channels;
  first: { amountUgx: number; method: PayMethod; paidOn: string; reference?: string };
}

@Injectable()
export class SavingsService {
  private readonly log = new Logger('Savings');

  constructor(
    @Inject(DB_POOL) private readonly pool: pg.Pool,
    @Inject(DealerService) private readonly dealer: DealerService,
    @Inject(DealerRepository) private readonly stockRepo: DealerRepository,
    @Inject(PaymentsService) private readonly payments: PaymentsService,
    @Inject(PartiesService) private readonly parties: PartiesService,
    @Inject(NotificationsService) private readonly notify: NotificationsService,
    @Inject(IamService) private readonly iam: IamService,
    @Inject(VehicleRegistry) private readonly registry: VehicleRegistry,
  ) {}

  // ---------- reading

  private async row(organisationId: string, id: string, sql: Sql = this.pool, lock = false): Promise<SavingRow> {
    const { rows: [r] } = await sql.query<SavingRow>(`SELECT ${COLS} FROM dealer.savings WHERE id = $1 AND organisation_id = $2${lock ? ' FOR UPDATE' : ''}`, [id, organisationId]);
    if (!r) throw new DealerError('saving_not_found', 'No such saving');
    return r;
  }

  private async entries(ids: string[], sql: Sql = this.pool): Promise<Map<string, EntryRow[]>> {
    const { rows } = await sql.query<EntryRow>(`SELECT ${ECOLS} FROM dealer.saving_entries WHERE saving_id = ANY($1) ORDER BY paid_on DESC, created_at DESC`, [ids]);
    const out = new Map<string, EntryRow[]>();
    for (const r of rows) out.set(r.savingId, [...(out.get(r.savingId) ?? []), r]);
    return out;
  }

  /** The car's name, kind, plate and price, as on the dealer's other pages. */
  private async car(organisationId: string, stockItemId: string | null) {
    if (!stockItemId) return null;
    const r = await this.dealer.get(organisationId, stockItemId).catch(() => undefined);
    if (!r) return null;
    const card = r.vehicleId ? await this.registry.card(r.vehicleId).catch(() => undefined) : undefined;
    const name = [r.make, r.model].filter(Boolean).join(' ') || 'Car';
    return {
      stockId: r.id, name: r.modelYear ? `${r.modelYear} ${name}` : name, kind: r.kind ?? null, status: r.status,
      plate: (card as { currentPlate?: string } | undefined)?.currentPlate ?? r.heldIdentifiers?.plate ?? null, askingPriceUgx: r.askingPriceUgx ?? null,
    };
  }

  /** Where a saving stands, worked out each time from its entries and today's date (nothing stored). */
  private state(s: SavingRow, es: EntryRow[], today: string) {
    const saved = es.reduce((n, e) => n + e.amountUgx, 0);
    const ins = es.filter((e) => e.kind === 'in');
    const last = ins[0];
    const quiet = days(last?.paidOn ?? s.startedOn, today);
    const everSaved = ins.reduce((n, e) => n + e.amountUgx, 0);
    const state: SavingState = s.status !== 'saving' ? s.status : saved >= s.goalUgx ? 'ready' : quiet >= DRIFT_DAYS ? 'drifting' : 'saving';
    return {
      savedUgx: s.status === 'saving' ? saved : everSaved, percent: Math.min(100, Math.floor(((s.status === 'saving' ? saved : everSaved) * 100) / s.goalUgx)),
      toGoUgx: Math.max(0, s.goalUgx - saved), state, daysQuiet: quiet,
      lastIn: last ? { paidOn: last.paidOn, amountUgx: last.amountUgx } : null,
      refundedUgx: -es.filter((e) => e.kind === 'refund').reduce((n, e) => n + e.amountUgx, 0),
    };
  }

  /** Every saving at the dealer, newest first, with the figures for the tiles. */
  async list(organisationId: string, today = kampalaToday()) {
    const { rows } = await this.pool.query<SavingRow>(`SELECT ${COLS} FROM dealer.savings WHERE organisation_id = $1 ORDER BY created_at DESC`, [organisationId]);
    const es = await this.entries(rows.map((r) => r.id));
    const items = await Promise.all(rows.map(async (s) => {
      const person = await this.parties.reveal(s.partyId);
      return {
        savingId: s.id, saver: { name: person?.name ?? null, phone: person?.phone ?? null }, car: await this.car(organisationId, s.stockItemId),
        goalKind: s.goalKind, goalUgx: s.goalUgx, startedOn: s.startedOn, ...this.state(s, es.get(s.id) ?? [], today),
      };
    }));
    const open = items.filter((i) => i.state === 'saving' || i.state === 'ready' || i.state === 'drifting');
    return {
      summary: {
        savers: open.length, heldUgx: open.reduce((n, i) => n + i.savedUgx, 0),
        ready: items.filter((i) => i.state === 'ready').length, drifting: items.filter((i) => i.state === 'drifting').length,
      },
      items,
    };
  }

  /** One saving: the saver, the car, the goal, every entry and who recorded it. */
  async detail(organisationId: string, id: string, today = kampalaToday()) {
    const s = await this.row(organisationId, id);
    const es = (await this.entries([id])).get(id) ?? [];
    const [person, names, sent] = await Promise.all([
      this.parties.reveal(s.partyId), this.iam.displayNames([...new Set(es.map((e) => e.recordedBy))]),
      this.pool.query<{ percent: number }>(`SELECT percent FROM dealer.saving_milestones WHERE saving_id = $1`, [id]),
    ]);
    let total = 0;
    const running = [...es].reverse().map((e) => (total += e.amountUgx)).reverse();
    return {
      savingId: s.id, status: s.status, goalKind: s.goalKind, goalUgx: s.goalUgx, hopedBy: s.hopedBy, channels: s.channels, startedOn: s.startedOn,
      planId: s.planId, closedAt: s.closedAt ? s.closedAt.toISOString() : null,
      saver: { name: person?.name ?? null, phone: person?.phone ?? null, nin: person?.nin ?? null },
      car: await this.car(organisationId, s.stockItemId),
      ...this.state(s, es, today),
      milestonesSent: sent.rows.map((r) => r.percent).sort((a, b) => a - b),
      entries: es.map((e, k) => ({ entryId: e.id, kind: e.kind, amountUgx: e.amountUgx, method: e.method, paidOn: e.paidOn, reference: e.reference, reason: e.reason,
        receiptNo: e.receiptNo, recordedBy: names.get(e.recordedBy) ?? null, savedAfterUgx: running[k]!, createdAt: e.createdAt.toISOString() })),
    };
  }

  /** One entry, for its printed receipt. */
  async receipt(organisationId: string, id: string, entryId: string) {
    const d = await this.detail(organisationId, id);
    const e = d.entries.find((x) => x.entryId === entryId);
    if (!e) throw new DealerError('payment_not_found', 'No such receipt');
    const org = await this.iam.organisation(organisationId);
    return {
      receiptNo: e.receiptNo, paidOn: e.paidOn, amountUgx: e.amountUgx, kind: e.kind, method: e.method, reference: e.reference, reason: e.reason,
      savedAfterUgx: e.savedAfterUgx, goalUgx: d.goalUgx, goalKind: d.goalKind, saver: { name: d.saver.name, phone: d.saver.phone }, car: d.car,
      dealer: { name: org?.tradingName ?? org?.legalName ?? 'Dealer', phone: (await this.stockRepo.settings(organisationId)).whatsappE164,
        logoId: (await this.iam.logoIds([organisationId])).get(organisationId) ?? null },
    };
  }

  /** For the dashboard: savers to call (drifting) and savers ready to buy. */
  async forToday(organisationId: string, today = kampalaToday()) {
    const { items } = await this.list(organisationId, today);
    return {
      drifting: items.filter((i) => i.state === 'drifting').sort((a, b) => b.daysQuiet - a.daysQuiet),
      ready: items.filter((i) => i.state === 'ready'),
      open: items.filter((i) => i.state === 'saving' || i.state === 'ready' || i.state === 'drifting').length,
      heldUgx: items.filter((i) => i.state === 'saving' || i.state === 'ready' || i.state === 'drifting').reduce((n, i) => n + i.savedUgx, 0),
    };
  }

  // ---------- writing

  /** A car to hold: in stock at this dealer and not held for another saver. */
  private async holdable(organisationId: string, stockItemId: string, savingId?: string) {
    const car = await this.dealer.get(organisationId, stockItemId).catch(() => undefined);
    if (!car || car.organisationId !== organisationId) throw new DealerError('stock_not_found', 'No such car in your stock');
    if (car.status !== 'in_stock') throw new DealerError('not_in_stock', 'This car is no longer for sale');
    if (car.reservedSavingId && car.reservedSavingId !== savingId) throw new DealerError('held_for_saver', 'This car is already held for another saver');
    return car;
  }

  private async insertEntry(tx: Sql, organisationId: string, savingId: string, userId: string,
    e: { kind: 'in' | 'refund' | 'to_sale'; amountUgx: number; method?: PayMethod | null; paidOn: string; reference?: string; reason?: string }) {
    const receiptNo = await this.payments.nextReceipt(tx, organisationId);
    const { rows: [r] } = await tx.query<{ id: string }>(
      `INSERT INTO dealer.saving_entries (saving_id, organisation_id, kind, amount_ugx, method, paid_on, reference, reason, receipt_no, recorded_by_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [savingId, organisationId, e.kind, e.amountUgx, e.method ?? null, e.paidOn, e.reference?.trim() || null, e.reason?.trim() || null, receiptNo, userId]);
    return { entryId: r!.id, receiptNo };
  }

  async create(actor: Actor, organisationId: string, n: NewSaving): Promise<string> {
    const settings = await this.stockRepo.settings(organisationId);
    if (settings.minSavingOpenUgx && n.first.amountUgx < settings.minSavingOpenUgx) {
      throw new DealerError('below_opening_amount', `Your business asks for at least UGX ${fmt(settings.minSavingOpenUgx)} to open a saving`);
    }
    if (n.stockItemId) {
      const car = await this.holdable(organisationId, n.stockItemId);
      if (car.askingPriceUgx && n.goalUgx > car.askingPriceUgx) throw new DealerError('saving_invalid', `The goal cannot be more than the car's price, UGX ${fmt(car.askingPriceUgx)}`);
    }
    if (n.first.amountUgx > n.goalUgx) throw new DealerError('saving_invalid', 'The first money in is more than the goal. Raise the goal or sell the car now');
    const partyId = await this.parties.recordPerson({ name: n.saver.name, phone: n.saver.phone, nin: n.saver.nin });
    const { id, rec } = await withTx(this.pool, async (tx) => {
      const { rows: [s] } = await tx.query<{ id: string }>(
        `INSERT INTO dealer.savings (organisation_id, party_id, stock_item_id, goal_kind, goal_ugx, hoped_by, channels, created_by_user_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [organisationId, partyId, n.stockItemId ?? null, n.goalKind, n.goalUgx, n.hopedBy ?? null, n.channels, actor.userId]);
      if (n.stockItemId) {
        const held = await tx.query(`UPDATE dealer.stock_items SET reserved_saving_id = $2 WHERE id = $1 AND status = 'in_stock' AND reserved_saving_id IS NULL`, [n.stockItemId, s!.id]);
        if (held.rowCount !== 1) throw new DealerError('held_for_saver', 'This car is already held for another saver');
      }
      const rec = await this.insertEntry(tx, organisationId, s!.id, actor.userId, { kind: 'in', ...n.first });
      await this.iam.audit({ actor, organisationId, action: 'dealer.saving_started', targetType: 'dealer_saving', targetId: s!.id, details: { goalKind: n.goalKind, goalUgx: n.goalUgx, receipt: rec.receiptNo } }, tx);
      return { id: s!.id, rec };
    });
    await this.tell(organisationId, id, rec.receiptNo, n.first.amountUgx);
    return id;
  }

  /** Money in: any amount, any time. */
  async addMoney(actor: Actor, organisationId: string, id: string, p: { amountUgx: number; method: PayMethod; paidOn: string; reference?: string }) {
    const rec = await withTx(this.pool, async (tx) => {
      const s = await this.row(organisationId, id, tx, true); // one entry at a time per saving
      if (s.status !== 'saving') throw new DealerError('saving_closed', s.status === 'sold' ? 'This saving already became a sale' : 'This saving was refunded and is closed');
      if (p.paidOn < s.startedOn) throw new DealerError('saving_invalid', 'Money in cannot be before the saving started');
      const r = await this.insertEntry(tx, organisationId, id, actor.userId, { kind: 'in', ...p });
      await this.iam.audit({ actor, organisationId, action: 'dealer.saving_money_in', targetType: 'dealer_saving', targetId: id, details: { receipt: r.receiptNo } }, tx);
      return r;
    });
    await this.tell(organisationId, id, rec.receiptNo, p.amountUgx);
    return rec;
  }

  /** A refund is always everything saved. The saving closes and a held car goes back on sale. */
  async refund(actor: Actor, organisationId: string, id: string, p: { method: PayMethod; reference?: string; reason: string }) {
    const { rec, amount } = await withTx(this.pool, async (tx) => {
      const s = await this.row(organisationId, id, tx, true);
      if (s.status !== 'saving') throw new DealerError('saving_closed', 'This saving is already closed');
      const saved = ((await this.entries([id], tx)).get(id) ?? []).reduce((n, e) => n + e.amountUgx, 0);
      if (saved <= 0) throw new DealerError('saving_invalid', 'There is nothing to refund');
      const r = await this.insertEntry(tx, organisationId, id, actor.userId, { kind: 'refund', amountUgx: -saved, method: p.method, paidOn: kampalaToday(), reference: p.reference, reason: p.reason });
      await tx.query(`UPDATE dealer.savings SET status = 'refunded', closed_at = now() WHERE id = $1`, [id]);
      await tx.query(`UPDATE dealer.stock_items SET reserved_saving_id = NULL WHERE reserved_saving_id = $1`, [id]);
      await this.iam.audit({ actor, organisationId, action: 'dealer.saving_refunded', targetType: 'dealer_saving', targetId: id, details: { receipt: r.receiptNo, amountUgx: saved, reason: p.reason } }, tx);
      return { rec: r, amount: saved };
    });
    await this.send(organisationId, id, 'saving_refund', { receipt: rec.receiptNo, amount: fmt(amount) });
    return rec;
  }

  /** Hold another car (or none: an amount, car chosen later). The car held before goes back on sale. */
  async moveCar(actor: Actor, organisationId: string, id: string, stockItemId: string | null) {
    if (stockItemId) await this.holdable(organisationId, stockItemId, id);
    await withTx(this.pool, async (tx) => {
      const s = await this.row(organisationId, id, tx, true);
      if (s.status !== 'saving') throw new DealerError('saving_closed', 'This saving is closed');
      await tx.query(`UPDATE dealer.stock_items SET reserved_saving_id = NULL WHERE reserved_saving_id = $1`, [id]);
      if (stockItemId) {
        const held = await tx.query(`UPDATE dealer.stock_items SET reserved_saving_id = $2 WHERE id = $1 AND status = 'in_stock' AND reserved_saving_id IS NULL`, [stockItemId, id]);
        if (held.rowCount !== 1) throw new DealerError('held_for_saver', 'This car is already held for another saver');
      }
      await tx.query(`UPDATE dealer.savings SET stock_item_id = $2 WHERE id = $1`, [id, stockItemId]);
      await this.iam.audit({ actor, organisationId, action: 'dealer.saving_car_changed', targetType: 'dealer_saving', targetId: id, details: { from: s.stockItemId, to: stockItemId } }, tx);
    });
  }

  /**
   * The goal is reached: sell the car. Everything saved is paid at the sale "from savings": the whole price when it
   * covers it, otherwise the deposit of an instalment sale. Returns the sale's payment record.
   */
  async sell(actor: Actor, organisationId: string, id: string,
    s: { stockItemId?: string; salePriceUgx: number; soldOn?: string; months?: number; firstDueOn?: string; reminders: boolean }): Promise<string> {
    const today = kampalaToday();
    const sv = await this.row(organisationId, id);
    if (sv.status !== 'saving') throw new DealerError('saving_closed', 'This saving is already closed');
    const saved = ((await this.entries([id])).get(id) ?? []).reduce((n, e) => n + e.amountUgx, 0);
    if (saved < sv.goalUgx) throw new DealerError('goal_not_reached', `The goal is not reached yet: UGX ${fmt(sv.goalUgx - saved)} to go`);
    const stockItemId = sv.stockItemId ?? s.stockItemId;
    if (!stockItemId) throw new DealerError('saving_invalid', 'Choose the car they are buying');
    await this.holdable(organisationId, stockItemId, id);
    const soldOn = s.soldOn ?? today;
    if (s.salePriceUgx < saved) throw new DealerError('saving_invalid', `The price cannot be less than what they saved, UGX ${fmt(saved)}`);
    const cash = s.salePriceUgx === saved;
    if (!cash && (!s.months || !s.firstDueOn)) throw new DealerError('saving_invalid', 'Give the number of monthly payments and when the first is due');
    if (!cash && s.firstDueOn! < soldOn) throw new DealerError('saving_invalid', 'The first payment cannot be due before the sale');
    const person = await this.parties.reveal(sv.partyId);
    if (!person?.phone) throw new DealerError('saving_invalid', "The saver's details are no longer on record");

    await this.pool.query(`UPDATE dealer.stock_items SET reserved_saving_id = NULL WHERE id = $1 AND reserved_saving_id = $2`, [stockItemId, id]);
    try {
      await this.dealer.markSold(actor, organisationId, stockItemId, s.salePriceUgx, soldOn, { fromSaving: true });
    } catch (err) {
      await this.pool.query(`UPDATE dealer.stock_items SET reserved_saving_id = $2 WHERE id = $1 AND status = 'in_stock' AND reserved_saving_id IS NULL`, [stockItemId, id]);
      throw err;
    }
    return this.payments.createPlan(actor, organisationId, stockItemId, {
      buyer: { partyId: sv.partyId, phone: person.phone },
      kind: cash ? 'cash' : 'instalments',
      ...(cash ? {} : { depositUgx: saved, months: s.months, firstDueOn: s.firstDueOn }),
      reminders: s.reminders,
      paidAtSale: { method: 'savings' },
      onCreated: async (tx, planId) => {
        await this.insertEntry(tx, organisationId, id, actor.userId, { kind: 'to_sale', amountUgx: -saved, paidOn: soldOn });
        await tx.query(`UPDATE dealer.savings SET status = 'sold', plan_id = $2, stock_item_id = $3, closed_at = now() WHERE id = $1`, [id, planId, stockItemId]);
        await this.iam.audit({ actor, organisationId, action: 'dealer.saving_sold', targetType: 'dealer_saving', targetId: id, details: { planId, amountUgx: saved } }, tx);
      },
    });
  }

  // ---------- messages

  private async send(organisationId: string, id: string, template: 'saving_receipt' | 'saving_milestone' | 'saving_goal_reached' | 'saving_refund', params: Record<string, string | number>) {
    try {
      const s = await this.row(organisationId, id);
      const person = await this.parties.reveal(s.partyId);
      if (!person?.phone) return;
      const org = await this.iam.organisation(organisationId);
      await this.notify.sendToPhone(person.phone, template, { dealer: org?.tradingName ?? org?.legalName ?? 'Your dealer', goal: fmt(s.goalUgx), ...params }, 'account', s.channels,
        { toPartyId: s.partyId, relatedType: 'dealer_saving', relatedId: id });
    } catch (e) {
      this.log.warn(`saving message not sent: ${(e as Error).message}`);
    }
  }

  /** The receipt, then any progress message newly passed (25, 50, 75 %), or the goal reached (100 %), each once. */
  private async tell(organisationId: string, id: string, receiptNo: string, amount: number) {
    const s = await this.row(organisationId, id);
    const saved = ((await this.entries([id])).get(id) ?? []).reduce((n, e) => n + e.amountUgx, 0);
    await this.send(organisationId, id, 'saving_receipt', { receipt: receiptNo, amount: fmt(amount), saved: fmt(saved) });
    const reached = MILESTONES.filter((m) => saved * 100 >= s.goalUgx * m);
    const { rows } = await this.pool.query<{ percent: number }>(
      `INSERT INTO dealer.saving_milestones (saving_id, percent) SELECT $1, unnest($2::int[]) ON CONFLICT DO NOTHING RETURNING percent`, [id, reached]);
    const top = Math.max(0, ...rows.map((r) => r.percent));
    if (top === 100) await this.send(organisationId, id, 'saving_goal_reached', {});
    else if (top) await this.send(organisationId, id, 'saving_milestone', { percent: top, saved: fmt(saved) });
  }
}

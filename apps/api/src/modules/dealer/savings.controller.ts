// Buyer savings and the dashboard's Today view (D-194). For managers and finance: they see and record all of a
// dealer's money. Every call acts for one dealer: the X-Organisation-Id header.
import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { tidyName, tidySentence } from '@sazo/contracts';
import { z } from 'zod';
import { Problem, badRequest } from '../../platform/problem.js';
import { CurrentActor, IamService, type Actor } from '../iam/index.js';
import { NIN } from './broker.controller.js';
import { dealerOrg } from './dealer-access.js';
import { DealerError } from './dealer.service.js';
import { PAY_METHODS, PaymentsService, kampalaToday } from './payments.service.js';
import { SavingsService } from './savings.service.js';

const Uuid = z.string().uuid();
const Money = z.number().int().positive().max(100_000_000_000);
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a date (YYYY-MM-DD)').refine((d) => !Number.isNaN(Date.parse(d)), 'not a date');
const Method = z.enum(PAY_METHODS as [string, ...string[]]) as z.ZodType<(typeof PAY_METHODS)[number]>;
const MoneyIn = z.object({
  amountUgx: Money, method: Method,
  paidOn: Day.refine((d) => d <= kampalaToday(), 'cannot be in the future'),
  reference: z.string().trim().max(80).optional(),
}).strict();

const NewSaving = z.object({
  saver: z.object({
    name: z.string().trim().min(2).max(80).transform(tidyName),
    phone: z.string().regex(/^\+[1-9]\d{7,14}$/, 'a phone number in international form, e.g. +256772123456'),
    nin: NIN,
  }).strict(),
  stockItemId: Uuid.nullable().optional(),
  goalKind: z.enum(['deposit', 'full_price']),
  goalUgx: Money,
  hopedBy: Day.nullable().optional(),
  channels: z.enum(['sms', 'whatsapp', 'both']).default('both'),
  first: MoneyIn,
}).strict();
const Refund = z.object({ method: Method, reference: z.string().trim().max(80).optional(), reason: z.string().trim().min(3).max(300).transform(tidySentence) }).strict();
const Move = z.object({ stockItemId: Uuid.nullable() }).strict();
const Sell = z.object({
  stockItemId: Uuid.optional(), salePriceUgx: Money,
  soldOn: Day.refine((d) => d <= kampalaToday(), 'cannot be in the future').optional(),
  months: z.number().int().min(1).max(120).optional(), firstDueOn: Day.optional(), reminders: z.boolean().default(true),
}).strict();

const STATUS: Record<string, number> = {
  saving_not_found: 404, stock_not_found: 404, payment_not_found: 404, not_in_stock: 409, held_for_saver: 409, saving_closed: 409,
  goal_not_reached: 409, below_opening_amount: 400, saving_invalid: 400, plan_invalid: 400, plan_exists: 409, not_sold: 409,
};
const TITLE: Record<number, string> = { 400: 'Invalid request', 404: 'Not found', 409: 'Conflict' };
function problem(err: unknown): never {
  if (err instanceof DealerError) {
    const status = STATUS[err.code] ?? 422;
    throw new Problem(status, err.code, TITLE[status] ?? 'Unprocessable', err.message);
  }
  throw err;
}
function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const b = schema.safeParse(body);
  if (!b.success) throw badRequest('invalid_request', b.error.issues[0]?.message ?? 'Check the fields', b.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  return b.data;
}
const id = (v: string, code: 'saving_not_found' | 'payment_not_found' = 'saving_not_found') => {
  if (!Uuid.safeParse(v).success) problem(new DealerError(code, 'Not found'));
  return v;
};

@Controller('dealer')
export class DealerSavingsController {
  constructor(
    @Inject(SavingsService) private readonly savings: SavingsService,
    @Inject(PaymentsService) private readonly payments: PaymentsService,
    @Inject(IamService) private readonly iam: IamService,
  ) {}

  private org(actor: Actor, orgId: string | undefined) {
    return dealerOrg(this.iam, actor, orgId, 'dealer.money.manage');
  }

  /** GET /v1/dealer/savings: every saving, with the figures for the tiles. */
  @Get('savings')
  async list(@CurrentActor() actor: Actor, @Headers('x-organisation-id') orgId: string | undefined) {
    return this.savings.list(await this.org(actor, orgId));
  }

  /** POST /v1/dealer/savings: start a saving with its first money in. The saver gets a receipt. */
  @Post('savings')
  @HttpCode(201)
  async create(@CurrentActor() actor: Actor, @Headers('x-organisation-id') orgId: string | undefined, @Body() body: unknown) {
    const org = await this.org(actor, orgId);
    const savingId = await this.savings.create(actor, org, parse(NewSaving, body)).catch(problem);
    return this.savings.detail(org, savingId);
  }

  @Get('savings/:id')
  async detail(@CurrentActor() actor: Actor, @Headers('x-organisation-id') orgId: string | undefined, @Param('id') sid: string) {
    return this.savings.detail(await this.org(actor, orgId), id(sid)).catch(problem);
  }

  /** POST /v1/dealer/savings/:id/money: money in, any amount. */
  @Post('savings/:id/money')
  @HttpCode(201)
  async money(@CurrentActor() actor: Actor, @Headers('x-organisation-id') orgId: string | undefined, @Param('id') sid: string, @Body() body: unknown) {
    return this.savings.addMoney(actor, await this.org(actor, orgId), id(sid), parse(MoneyIn, body)).catch(problem);
  }

  /** POST /v1/dealer/savings/:id/refund: everything saved goes back; the saving closes. */
  @Post('savings/:id/refund')
  @HttpCode(201)
  async refund(@CurrentActor() actor: Actor, @Headers('x-organisation-id') orgId: string | undefined, @Param('id') sid: string, @Body() body: unknown) {
    return this.savings.refund(actor, await this.org(actor, orgId), id(sid), parse(Refund, body)).catch(problem);
  }

  /** POST /v1/dealer/savings/:id/car { stockItemId | null }: hold another car, or none. */
  @Post('savings/:id/car')
  @HttpCode(204)
  async car(@CurrentActor() actor: Actor, @Headers('x-organisation-id') orgId: string | undefined, @Param('id') sid: string, @Body() body: unknown) {
    await this.savings.moveCar(actor, await this.org(actor, orgId), id(sid), parse(Move, body).stockItemId).catch(problem);
  }

  /** POST /v1/dealer/savings/:id/sell: the goal is reached; the car is sold and the saving pays for it. */
  @Post('savings/:id/sell')
  @HttpCode(201)
  async sell(@CurrentActor() actor: Actor, @Headers('x-organisation-id') orgId: string | undefined, @Param('id') sid: string, @Body() body: unknown) {
    const planId = await this.savings.sell(actor, await this.org(actor, orgId), id(sid), parse(Sell, body)).catch(problem);
    return { planId };
  }

  @Get('savings/:id/receipts/:entryId')
  async receipt(@CurrentActor() actor: Actor, @Headers('x-organisation-id') orgId: string | undefined, @Param('id') sid: string, @Param('entryId') eid: string) {
    return this.savings.receipt(await this.org(actor, orgId), id(sid), id(eid, 'payment_not_found')).catch(problem);
  }

  /**
   * GET /v1/dealer/today: the dashboard's Today view. A headline, the people to call (late payments first, then
   * payments due today, then savers gone quiet), savers ready to buy, and money owed with late payments by age.
   */
  @Get('today')
  async today(@CurrentActor() actor: Actor, @Headers('x-organisation-id') orgId: string | undefined) {
    const org = await this.org(actor, orgId);
    const today = kampalaToday();
    const [pays, sv, due] = await Promise.all([this.payments.list(org, 'owing', today), this.savings.forToday(org, today), this.payments.dueThisMonth(org, today)]);
    const calls = [
      ...pays.items.filter((p) => p.state === 'late').sort((a, b) => b.daysLate - a.daysLate).map((p) => ({ kind: 'late' as const, planId: p.planId, name: p.buyer.name, phone: p.buyer.phone, car: p.car.name,
        seq: p.next?.seq ?? null, of: p.months ?? 1, amountUgx: p.lateUgx, dueOn: p.next?.dueOn ?? null, days: p.daysLate })),
      ...pays.items.filter((p) => p.state === 'owing' && p.next?.daysUntil === 0).map((p) => ({ kind: 'due_today' as const, planId: p.planId, name: p.buyer.name, phone: p.buyer.phone, car: p.car.name,
        seq: p.next!.seq, of: p.months ?? 1, amountUgx: p.next!.owingUgx, dueOn: p.next!.dueOn, days: 0 })),
      ...sv.drifting.map((s) => ({ kind: 'drifting' as const, savingId: s.savingId, name: s.saver.name, phone: s.saver.phone, car: s.car?.name ?? null,
        percent: s.percent, days: s.daysQuiet, savedUgx: s.savedUgx })),
    ];
    const tracked = pays.items.length + sv.open;
    const behind = pays.items.filter((p) => p.state === 'late').length + sv.drifting.length;
    const bucket = (lo: number, hi: number) => {
      const xs = pays.items.filter((p) => p.state === 'late' && p.daysLate >= lo && p.daysLate <= hi);
      return { buyers: xs.length, amountUgx: xs.reduce((n, p) => n + p.lateUgx, 0) };
    };
    return {
      headline: { tracked, onTrack: tracked - behind, toCall: calls.length },
      calls,
      ready: sv.ready.map((s) => ({ savingId: s.savingId, name: s.saver.name, phone: s.saver.phone, car: s.car, goalKind: s.goalKind, savedUgx: s.savedUgx })),
      owed: {
        owedUgx: pays.summary.owedUgx, collectedThisMonthUgx: pays.summary.receivedThisMonthUgx, dueThisMonthUgx: due,
        late: { d1to30: bucket(1, 30), d31to60: bucket(31, 60), d61to90: bucket(61, 90), over90: bucket(91, 100_000) },
        savingsHeldUgx: sv.heldUgx,
      },
    };
  }
}

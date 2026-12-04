import { KIND_LABELS, formatUgx, type VehicleKind } from '@sazo/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { AppFrame } from '@/components/app-frame/app-frame';
import { Avatar } from '@/components/avatar';
import { BackButton } from '@/components/back-button';
import { Flash } from '@/components/flash';
import { Icon } from '@/components/icon';
import { Pager, pageHref, paginate } from '@/components/pager';
import { Popup } from '@/components/popup';
import { PrintButton } from '@/components/share-buttons';
import { api, isSignedIn } from '@/lib/api';
import { localPhone } from '@/lib/phone';
import { roleLabel, seesMoney } from '@/lib/roles';
import type { DealerSettings, Me, MyOrganisation, StockItem } from '@/lib/types';
import { METHOD, Pill, longDate, shortDate } from '../../dashboard-bits';
import { moveSavingCar, refundSaving, savingMoneyIn } from '../../savings-actions';
import { SellFromSavingForm, StartSavingForm, type CarChoice } from '../../savings-forms';

export const metadata: Metadata = { title: 'Savings', robots: { index: false } };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type State = 'saving' | 'ready' | 'drifting' | 'refunded' | 'sold';
interface Car { stockId: string; name: string; kind: string | null; status: string; plate: string | null; askingPriceUgx: number | null }
interface Item {
  savingId: string; saver: { name: string | null; phone: string | null }; car: Car | null; goalKind: 'deposit' | 'full_price'; goalUgx: number; startedOn: string;
  savedUgx: number; percent: number; toGoUgx: number; state: State; daysQuiet: number; lastIn: { paidOn: string; amountUgx: number } | null; refundedUgx: number;
}
interface List { summary: { savers: number; heldUgx: number; ready: number; drifting: number }; items: Item[] }
interface Entry {
  entryId: string; kind: 'in' | 'refund' | 'to_sale'; amountUgx: number; method: string | null; paidOn: string; reference: string | null; reason: string | null;
  receiptNo: string; recordedBy: string | null; savedAfterUgx: number;
}
interface Detail extends Omit<Item, 'saver'> {
  status: 'saving' | 'refunded' | 'sold'; hopedBy: string | null; channels: 'sms' | 'whatsapp' | 'both'; planId: string | null;
  saver: { name: string | null; phone: string | null; nin: string | null }; milestonesSent: number[]; entries: Entry[];
}
interface Receipt {
  receiptNo: string; paidOn: string; amountUgx: number; kind: Entry['kind']; method: string | null; reference: string | null; reason: string | null;
  savedAfterUgx: number; goalUgx: number; goalKind: 'deposit' | 'full_price'; saver: { name: string | null; phone: string | null }; car: Car | null;
  dealer: { name: string; phone: string | null; logoId?: string | null };
}
type SP = Promise<{ s?: string; new?: string; show?: string; q?: string; page?: string; receipt?: string; sell?: string; done?: string; error?: string }>;

const FILTERS: [string, string][] = [['all', 'All'], ['saving', 'Saving'], ['ready', 'Ready to buy'], ['drifting', 'Drifting'], ['sold', 'Sold'], ['refunded', 'Refunded']];
const full = (n: number) => formatUgx(n, false);
const today = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const goalText = (k: 'deposit' | 'full_price') => (k === 'deposit' ? 'Deposit' : 'Full price');
const CHANNELS = { both: 'SMS and WhatsApp', sms: 'SMS', whatsapp: 'WhatsApp' };
const ENTRY: Record<Entry['kind'], string> = { in: 'Money in', refund: 'Refund', to_sale: 'Paid to the sale' };
const pillText = (i: { state: State; daysQuiet: number }) => (i.state === 'drifting' ? `Drifting · ${i.daysQuiet} days` : undefined);
const Bar = ({ percent }: { percent: number }) => (
  <div className="h-2 w-full overflow-hidden rounded-full bg-soft-2" role="presentation">
    <div className={`h-full rounded-full ${percent >= 100 ? 'bg-ok-text' : 'bg-primary-container'}`} style={{ width: `${Math.max(2, Math.min(100, percent))}%` }} />
  </div>
);
/** A car from the stock list, as the savings forms show it. */
function choice(c: StockItem): CarChoice {
  const v = c.vehicle;
  const name = [c.details.modelYear ?? v?.year, v?.make ?? c.details.make, v?.model ?? c.details.model].filter(Boolean).join(' ') || 'Car';
  const kind = (c.details as { kind?: string | null }).kind ?? v?.kind ?? null;
  return { stockId: c.stockId, name, plate: v?.currentPlate ?? c.held?.plate ?? null, kind: kind ? KIND_LABELS[kind as VehicleKind] ?? kind : null, askingPriceUgx: c.askingPriceUgx };
}

/** Buyer savings (D-194): for managers and finance. The list, starting a saving, and one saver with every entry. */
export default async function DealerSavings({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const { id } = await params;
  const sp = await searchParams;
  if (!(await isSignedIn())) redirect(`/sign-in?next=/dealer/${id}/savings`);
  const org = (await api<MyOrganisation[]>('/me/organisations', { auth: true })).find((o) => o.id === id);
  if (!org || org.type !== 'dealer') notFound();
  if (org.status !== 'approved') redirect(`/dealer/${id}`);
  if (!seesMoney(org.role)) redirect(`/dealer/${id}/dashboard`);
  const as = { auth: true, headers: { 'X-Organisation-Id': id } };
  const base = `/dealer/${id}/savings`;
  const me = await api<Me>('/me', { auth: true }).catch(() => undefined);
  const freeCars = async () => (await api<{ items: StockItem[] }>('/dealer/stock?status=in_stock', as).then((r) => r.items).catch(() => [] as StockItem[]))
    .filter((c) => !c.reservedSavingId).map(choice);
  const notices = (
    <>
      {sp.done && <Flash className="rounded-lg border border-ok-line bg-ok-fill p-3 font-semibold text-ok-text">{sp.done}</Flash>}
      {sp.error && <p role="alert" className="rounded-lg border border-bad-line bg-bad-fill p-3 font-semibold text-bad-text">{sp.error}</p>}
    </>
  );
  const frame = (children: React.ReactNode) => (
    <AppFrame workspace="dealer" org={id} viewer={{ platformRoles: [], orgRole: org.role, approved: true }} business={{ name: org.tradingName ?? org.legalName, approved: true }}
      person={me ? { name: me.displayName, role: roleLabel(org.role) } : undefined}>
      {children}
    </AppFrame>
  );

  // ---------- Start a saving
  if (sp.new) {
    const [cars, settings] = await Promise.all([freeCars(), api<DealerSettings>('/dealer/settings', as).catch(() => undefined)]);
    return frame(
      <>
        <p><BackButton href={base} /></p>
        {notices}
        <div>
          <h1 className="font-display text-2xl font-extrabold tracking-tight md:text-3xl">Start a saving</h1>
          <p className="mt-1 max-w-2xl text-muted">A buyer saves with you, any amount at any time. When the goal is reached you sell them the car.</p>
        </div>
        <StartSavingForm org={id} cars={cars} minDepositPercent={settings?.minDepositPercent ?? null} minOpenUgx={settings?.minSavingOpenUgx ?? null} />
      </>,
    );
  }

  // ---------- One saver
  const sid = sp.s && UUID.test(sp.s) ? sp.s : undefined;
  if (sid) {
    const d = await api<Detail>(`/dealer/savings/${sid}`, as).catch(() => undefined);
    if (!d) redirect(`${base}?error=${encodeURIComponent('That saving was not found.')}`);
    const receiptId = sp.receipt && UUID.test(sp.receipt) ? sp.receipt : undefined;
    if (receiptId) {
      const r = await api<Receipt>(`/dealer/savings/${sid}/receipts/${receiptId}`, as).catch(() => undefined);
      if (r) {
        return frame(
          <>
            <p className="print:hidden"><BackButton href={`${base}?s=${sid}`} /></p>
            <article aria-labelledby="rc-h" className="max-w-xl rounded-[14px] border border-line bg-card p-6">
              <div className="flex items-start justify-between gap-3">
                <div><p className="text-xs font-bold uppercase tracking-wider text-label">{r.kind === 'refund' ? 'Refund receipt' : 'Savings receipt'}</p><h1 id="rc-h" className="font-display text-2xl font-extrabold">{r.receiptNo}</h1></div>
                <div className="flex items-center gap-3">
                  <div className="text-right"><p className="font-bold">{r.dealer.name}</p>{r.dealer.phone && <p className="text-sm text-muted">{localPhone(r.dealer.phone)}</p>}</div>
                  {r.dealer.logoId && <Avatar name={r.dealer.name} pictureId={r.dealer.logoId} size={56} logo />}
                </div>
              </div>
              <dl className="mt-5 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
                <dt className="text-muted">Date</dt><dd className="font-semibold">{longDate(r.paidOn)}</dd>
                <dt className="text-muted">{r.kind === 'refund' ? 'Paid back to' : 'Received from'}</dt><dd className="font-semibold">{r.saver.name ?? 'Saver'}{r.saver.phone ? ` · ${localPhone(r.saver.phone)}` : ''}</dd>
                <dt className="text-muted">Saving for</dt><dd className="font-semibold">{r.car ? `${r.car.name}${r.car.plate ? ` · ${r.car.plate}` : ''}` : 'A car chosen later'}</dd>
                <dt className="text-muted">Amount</dt><dd className="font-display text-xl font-extrabold tabular-nums">{full(Math.abs(r.amountUgx))}</dd>
                <dt className="text-muted">{r.kind === 'refund' ? 'Paid back by' : 'Paid by'}</dt><dd className="font-semibold">{r.method ? METHOD[r.method] ?? r.method : 'Moved to the sale'}{r.reference ? ` · ${r.reference}` : ''}</dd>
                {r.reason && <><dt className="text-muted">Reason</dt><dd>{r.reason}</dd></>}
                <dt className="text-muted">Goal ({goalText(r.goalKind).toLowerCase()})</dt><dd className="tabular-nums">{full(r.goalUgx)}</dd>
                <dt className="text-muted">Saved after this</dt><dd className="font-bold tabular-nums">{full(r.savedAfterUgx)}</dd>
              </dl>
              <p className="mt-6 text-xs text-muted">Recorded on SAZO by {r.dealer.name}. SAZO keeps the record; no money moves through SAZO.</p>
            </article>
            <div className="print:hidden"><PrintButton primary /></div>
          </>,
        );
      }
    }
    const open = d.status === 'saving';
    const cars = open ? await freeCars() : [];
    const pagedEntries = paginate(d.entries, sp.page);
    return frame(
      <>
        <p className="print:hidden"><BackButton href={base} /></p>
        {notices}
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2"><h1 className="font-display text-2xl font-extrabold tracking-tight md:text-3xl">{d.saver.name ?? 'Saver'}</h1><Pill state={d.state} text={pillText(d)} /></div>
            <p className="mt-1 text-muted">{d.saver.phone ? localPhone(d.saver.phone) : ''}{d.saver.nin ? ` · NIN ${d.saver.nin}` : ''} · saving since {longDate(d.startedOn)} · messages by {CHANNELS[d.channels]}</p>
          </div>
          <div className="flex flex-wrap gap-2 print:hidden">
            {open && (
              <Popup title="Record money in" button={<><Icon name="add" />Record money in</>} buttonClassName="btn btn-primary">
                <form action={savingMoneyIn} className="space-y-3">
                  <input type="hidden" name="org" value={id} /><input type="hidden" name="saving" value={d.savingId} />
                  <p className="text-sm text-muted">{d.saver.name ?? 'Saver'} · saved {full(d.savedUgx)} of {full(d.goalUgx)}</p>
                  <div><label htmlFor="mi-amount" className="label">Amount (UGX)</label><input id="mi-amount" name="amount" required inputMode="numeric" className="field tabular-nums" />
                    <p className="mt-1 text-xs text-muted">Any amount. Savings never refuse money.</p></div>
                  <div><label htmlFor="mi-method" className="label">How was it paid?</label>
                    <select id="mi-method" name="method" className="field" defaultValue="cash">{Object.entries(METHOD).filter(([k]) => k !== 'correction' && k !== 'savings').map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div><label htmlFor="mi-date" className="label">Date</label><input id="mi-date" name="paidOn" type="date" required min={d.startedOn} max={today()} defaultValue={today()} className="field" /></div>
                    <div><label htmlFor="mi-ref" className="label">Reference (optional)</label><input id="mi-ref" name="reference" maxLength={80} placeholder="MoMo ID, bank slip" className="field" /></div>
                  </div>
                  <p className="rounded-lg bg-lime/30 p-3 text-sm">{d.saver.name ?? 'The saver'} gets a receipt by {CHANNELS[d.channels]}, with what is saved so far.</p>
                  <div className="flex justify-end"><button className="btn btn-primary">Save and send receipt</button></div>
                </form>
              </Popup>
            )}
            <PrintButton />
          </div>
        </div>

        <div className="grid items-start gap-5 xl:grid-cols-[1fr_380px]">
          <div className="space-y-5">
            <section className="rounded-[14px] border border-line bg-card p-4 md:p-5">
              <h2 className="font-display text-lg font-bold">Progress</h2>
              <dl className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {([[`Goal (${goalText(d.goalKind).toLowerCase()})`, full(d.goalUgx)], [open ? 'Saved' : 'Saved in all', full(d.savedUgx)],
                  [open ? 'Still to save' : d.status === 'refunded' ? 'Refunded' : 'Paid to the sale', open ? full(d.toGoUgx) : d.status === 'refunded' ? full(d.refundedUgx) : full(d.savedUgx)],
                  ['Last money in', d.lastIn ? shortDate(d.lastIn.paidOn) : 'None']] as [string, string][]).map(([k, v]) => (
                  <div key={k} className="rounded-xl border border-line bg-soft/60 p-3"><dt className="text-xs font-bold uppercase tracking-wider text-label">{k}</dt><dd className="mt-1 font-display text-xl font-extrabold tabular-nums">{v}</dd></div>
                ))}
              </dl>
              <div className="mt-4"><Bar percent={d.percent} /></div>
              <p className="mt-1.5 text-sm text-muted">
                {d.percent}% of the goal.{d.hopedBy ? ` Hoped for by ${longDate(d.hopedBy)}.` : ''}
                {open && (d.milestonesSent.length ? ` Messages sent at ${d.milestonesSent.map((m) => `${m}%`).join(', ')}.` : ' A message goes at 25%, 50%, 75% and when the goal is reached.')}
                {d.state === 'drifting' && ` No money in for ${d.daysQuiet} days: worth a call.`}
              </p>
            </section>

            <section className="rounded-[14px] border border-line bg-card p-4 md:p-5">
              <div className="flex items-center justify-between gap-2"><h2 className="font-display text-lg font-bold">Money in and out</h2><span className="text-sm text-muted">{plural(d.entries.length, 'entry', 'entries')}</span></div>
              <div className="mt-2 overflow-x-auto">
                <table className="stack-table w-full text-sm">
                  <thead className="border-b border-line text-left text-[11px] uppercase tracking-wider text-label">
                    <tr><th className="py-2 pr-3">Date</th><th className="py-2 pr-3">Receipt</th><th className="py-2 pr-3">What</th><th className="py-2 pr-3">Recorded by</th><th className="py-2 pr-3 text-right">Amount (UGX)</th><th className="py-2 pr-3 text-right">Saved after (UGX)</th><th className="py-2"><span className="sr-only">Receipt</span></th></tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {pagedEntries.items.map((e) => (
                      <tr key={e.entryId}>
                        <td data-label="Date" className="py-2.5 pr-3 whitespace-nowrap">{longDate(e.paidOn)}</td>
                        <td data-label="Receipt" className="py-2.5 pr-3 font-semibold">{e.receiptNo}</td>
                        <td data-label="What" className="py-2.5 pr-3">{ENTRY[e.kind]}{e.method ? ` · ${METHOD[e.method] ?? e.method}` : ''}{e.reference ? ` · ${e.reference}` : ''}{e.reason ? <span className="block text-xs text-muted">{e.reason}</span> : null}</td>
                        <td data-label="Recorded by" className="py-2.5 pr-3 text-muted">{e.recordedBy ?? ''}</td>
                        <td data-label="Amount (UGX)" className={`py-2.5 pr-3 text-right tabular-nums ${e.amountUgx < 0 ? 'text-bad-text' : ''}`}>{e.amountUgx.toLocaleString('en-US')}</td>
                        <td data-label="Saved after (UGX)" className="py-2.5 pr-3 text-right font-bold tabular-nums">{e.savedAfterUgx.toLocaleString('en-US')}</td>
                        <td className="py-2.5 print:hidden"><Link href={`${base}?s=${d.savingId}&receipt=${e.entryId}`} className="btn-soft"><Icon name="receipt_long" size={16} />Receipt</Link></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pager paged={pagedEntries} href={pageHref(base, { s: d.savingId })} noun="entries" label="Pages of entries" />
              <p className="mt-2 text-xs text-muted">Entries are never changed. There is no interest and no fee.</p>
            </section>
          </div>

          <aside className="space-y-4 print:hidden">
            <section className="rounded-[14px] border border-line bg-card p-4 md:p-5">
              <h2 className="font-display text-lg font-bold">The car</h2>
              {d.car ? (
                <>
                  <p className="mt-2 font-semibold">{d.car.name}</p>
                  <p className="text-sm text-muted">{[d.car.kind ? KIND_LABELS[d.car.kind as VehicleKind] ?? d.car.kind : null, d.car.plate, d.car.askingPriceUgx ? formatUgx(d.car.askingPriceUgx) : null].filter(Boolean).join(' · ')}</p>
                  {open && <p className="mt-2 flex items-center gap-2 text-sm font-semibold"><Icon name="lock" size={18} />Held for {d.saver.name ?? 'this saver'}</p>}
                </>
              ) : <p className="mt-2 text-sm text-muted">No car yet. They choose one when the goal is reached.</p>}
              <div className="mt-3 flex flex-wrap gap-2">
                {d.car && <Link href={`/dealer/${id}/car/${d.car.stockId}`} className="btn-soft"><Icon name="directions_car" size={16} />Open the car</Link>}
                {open && (
                  <Popup title={d.car ? 'Move to another car' : 'Hold a car'} button={<><Icon name="compare_arrows" size={16} />{d.car ? 'Move to another car' : 'Hold a car'}</>} buttonClassName="btn-soft">
                    <form action={moveSavingCar} className="space-y-3">
                      <input type="hidden" name="org" value={id} /><input type="hidden" name="saving" value={d.savingId} />
                      <div><label htmlFor="mv-car" className="label">Car</label>
                        <select id="mv-car" name="car" className="field" defaultValue={cars[0]?.stockId ?? ''}>
                          {cars.map((c) => <option key={c.stockId} value={c.stockId}>{c.name}{c.plate ? ` · ${c.plate}` : ''}{c.askingPriceUgx ? ` · ${formatUgx(c.askingPriceUgx)}` : ''}</option>)}
                          <option value="">No car, chosen later</option>
                        </select></div>
                      <p className="text-sm text-muted">{d.car ? `The ${d.car.name} goes back on sale.` : 'The car chosen is held for them.'} The goal stays {full(d.goalUgx)}.</p>
                      <div className="flex justify-end"><button className="btn btn-primary">Save</button></div>
                    </form>
                  </Popup>
                )}
              </div>
            </section>

            {open && (
              <section className="rounded-[14px] border border-line bg-card p-4 md:p-5">
                <h2 className="font-display text-lg font-bold">When the goal is reached</h2>
                <p className="mt-2 text-sm text-muted">
                  {d.goalKind === 'deposit' ? `The saving becomes the deposit of an instalment sale: ${full(d.goalUgx)} or more already paid.` : 'The saving pays the whole price.'}
                </p>
                {d.state === 'ready' ? (
                  <Popup title="Sell the car" startOpen={sp.sell === '1'} button={<><Icon name="sell" />Sell the car</>} buttonClassName="btn btn-primary mt-3 w-full" wide>
                    <SellFromSavingForm org={id} savingId={d.savingId} savedUgx={d.savedUgx} cars={cars}
                      car={d.car ? { stockId: d.car.stockId, name: d.car.name, plate: d.car.plate, kind: d.car.kind, askingPriceUgx: d.car.askingPriceUgx } : null} />
                  </Popup>
                ) : <button type="button" disabled className="btn mt-3 w-full border border-line text-muted"><Icon name="sell" />Sell the car (at 100%)</button>}
              </section>
            )}

            {open && d.savedUgx > 0 && (
              <section className="rounded-[14px] border border-line bg-card p-4 md:p-5">
                <h3 className="font-bold">Stop saving</h3>
                <p className="mt-1 text-sm text-muted">{d.saver.name ?? 'The saver'} gets back everything saved, {full(d.savedUgx)}. A refund is always in full.</p>
                <Popup title={`Refund ${d.saver.name ?? 'the saver'} in full?`} button={<><Icon name="money_off" size={16} />Refund in full</>} buttonClassName="btn-soft btn-soft-bad mt-3">
                  <form action={refundSaving} className="space-y-3">
                    <input type="hidden" name="org" value={id} /><input type="hidden" name="saving" value={d.savingId} />
                    <p className="text-sm">They get back <b>{full(d.savedUgx)}</b>, everything saved. The saving closes{d.car ? ` and the ${d.car.name} goes back on sale` : ''}.</p>
                    <div><label htmlFor="rf-method" className="label">How is it paid back?</label>
                      <select id="rf-method" name="method" className="field" defaultValue="cash">{Object.entries(METHOD).filter(([k]) => k !== 'correction' && k !== 'savings').map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
                    <div><label htmlFor="rf-ref" className="label">Reference (optional)</label><input id="rf-ref" name="reference" maxLength={80} placeholder="e.g. MoMo ID or bank slip number" className="field" /></div>
                    <div><label htmlFor="rf-reason" className="label">Reason</label><input id="rf-reason" name="reason" required minLength={3} maxLength={300} className="field" /></div>
                    <p className="text-xs text-muted">The refund gets a receipt number and the saver is told by {CHANNELS[d.channels]}. It can&apos;t be undone.</p>
                    <div className="flex justify-end"><button className="btn text-white" style={{ background: 'var(--color-bad-text)' }}><Icon name="money_off" />Refund in full</button></div>
                  </form>
                </Popup>
              </section>
            )}
            {d.status === 'sold' && d.planId && (
              <section className="rounded-[14px] border border-line bg-card p-4 md:p-5">
                <h2 className="font-display text-lg font-bold">The sale</h2>
                <p className="mt-2 text-sm text-muted">The saving paid {full(d.savedUgx)} at the sale.</p>
                <Link href={`/dealer/${id}/payments?plan=${d.planId}`} className="btn-soft mt-3"><Icon name="receipt_long" size={16} />Open the payments</Link>
              </section>
            )}
          </aside>
        </div>
      </>,
    );
  }

  // ---------- The list
  const list = await api<List>('/dealer/savings', as);
  const show = FILTERS.some(([k]) => k === sp.show) ? sp.show! : 'all';
  const q = (sp.q ?? '').trim().toLowerCase();
  const matches = (i: Item) => !q || [i.saver.name, i.saver.phone, i.saver.phone ? localPhone(i.saver.phone) : '', i.car?.name, i.car?.plate]
    .some((x) => x && x.toLowerCase().replace(/\s/g, '').includes(q.replace(/\s/g, '')));
  const count = (k: string) => list.items.filter((i) => k === 'all' || i.state === k).length;
  const items = list.items.filter((i) => (show === 'all' || i.state === show) && matches(i));
  const paged = paginate(items, sp.page);
  return frame(
    <>
      {notices}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-extrabold tracking-tight md:text-3xl">Savings</h1>
          <p className="mt-1 max-w-2xl text-muted">Buyers saving with you for a car or a deposit. The money stays with your business; SAZO keeps the record.</p>
        </div>
        <Link href={`${base}?new=1`} className="btn btn-primary"><Icon name="add" />Start a saving</Link>
      </div>
      <section aria-label="Summary" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {([
          ['group', 'Saving now', plural(list.summary.savers, 'saver'), 'Not counting refunded or sold', ''],
          ['savings', 'Saved with you', formatUgx(list.summary.heldUgx), 'Money in, less refunds', ''],
          ['check_circle', 'Ready to buy', String(list.summary.ready), 'Reached their goal', 'lime'],
          ['hourglass_empty', 'Drifting', String(list.summary.drifting), 'No money in for 30 days or more', 'warn'],
        ] as const).map(([icon, label, value, sub, tone]) => (
          <div key={label} className="flex items-start gap-3 rounded-[14px] border border-line bg-card p-4">
            <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${tone === 'lime' ? 'bg-lime/30 text-primary' : tone === 'warn' ? 'bg-warn-fill text-warn-text' : 'bg-soft text-primary-container'}`}><Icon name={icon} size={20} /></span>
            <span className="min-w-0"><span className="block text-xs font-semibold text-muted">{label}</span><span className="block font-display text-2xl font-extrabold tabular-nums">{value}</span><span className="block text-xs text-muted">{sub}</span></span>
          </div>
        ))}
      </section>
      <section className="rounded-[14px] border border-line bg-card p-4 md:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <nav aria-label="Show" className="flex flex-wrap gap-2">
            {FILTERS.map(([k, l]) => (
              <Link key={k} href={`${base}?${new URLSearchParams({ ...(k === 'all' ? {} : { show: k }), ...(sp.q ? { q: sp.q } : {}) })}`} aria-current={show === k ? 'page' : undefined}
                className={`rounded-full border-2 px-3 py-1.5 text-sm font-semibold ${show === k ? 'border-primary-container bg-soft text-primary-container' : 'border-line text-ink'}`}>{l} {count(k)}</Link>
            ))}
          </nav>
          <form className="flex items-center gap-2 rounded-lg border border-line px-3 sm:min-w-72">
            {show !== 'all' && <input type="hidden" name="show" value={show} />}
            <Icon name="search" size={18} className="text-muted" /><label htmlFor="sv-q" className="sr-only">Search savings</label>
            <input id="sv-q" name="q" defaultValue={sp.q ?? ''} placeholder="Search by name, phone, car or plate" className="min-h-10 w-full bg-transparent outline-none" />
          </form>
        </div>
        {items.length === 0 ? (
          <p className="mt-4 rounded-[14px] border border-dashed border-line-strong p-6 text-center text-muted">{list.items.length ? 'No savings match.' : 'No savings yet. Start one when a buyer wants to save for a car.'}</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="stack-table w-full text-sm">
              <thead className="border-b border-line text-left text-[11px] uppercase tracking-wider text-label">
                <tr><th className="py-2 pr-3">Saver</th><th className="py-2 pr-3">Saving for</th><th className="py-2 pr-3">Goal (UGX)</th><th className="py-2 pr-3 text-right">Saved (UGX)</th><th className="w-44 py-2 pr-3">Progress</th><th className="py-2 pr-3">Last money in</th><th className="py-2">Status</th></tr>
              </thead>
              <tbody className="divide-y divide-line">
                {paged.items.map((i) => (
                  <tr key={i.savingId}>
                    <td data-label="Saver" className="py-3 pr-3"><Link href={`${base}?s=${i.savingId}`} className="block font-semibold hover:text-primary-container">{i.saver.name ?? 'Saver'}</Link><span className="text-xs text-muted">{i.saver.phone ? localPhone(i.saver.phone) : ''}</span></td>
                    <td data-label="Saving for" className="py-3 pr-3"><span className="block font-semibold">{i.car?.name ?? 'Any car'}</span><span className="text-xs text-muted">{i.car ? `${i.car.plate ?? ''}${i.state === 'saving' || i.state === 'ready' || i.state === 'drifting' ? `${i.car.plate ? ' · ' : ''}held` : ''}` : 'An amount'}</span></td>
                    <td data-label="Goal (UGX)" className="py-3 pr-3"><span className="block tabular-nums">{i.goalUgx.toLocaleString('en-US')}</span><span className="text-xs text-muted">{goalText(i.goalKind)}</span></td>
                    <td data-label="Saved (UGX)" className="py-3 pr-3 text-right font-bold tabular-nums">{i.savedUgx.toLocaleString('en-US')}</td>
                    <td data-label="Progress" className="py-3 pr-3">{i.state === 'refunded' ? <span className="text-xs text-muted">{full(i.refundedUgx)} given back</span> : (
                      <><Bar percent={i.percent} /><span className="mt-1 block text-xs text-muted">{i.percent}%{i.toGoUgx && i.state !== 'sold' ? ` · ${i.toGoUgx.toLocaleString('en-US')} to go` : ''}</span></>
                    )}</td>
                    <td data-label="Last money in" className="py-3 pr-3"><span className="block">{i.lastIn ? shortDate(i.lastIn.paidOn) : 'None'}</span>{i.lastIn && <span className="text-xs text-muted">{formatUgx(i.lastIn.amountUgx)}</span>}</td>
                    <td data-label="Status" className="py-3"><Pill state={i.state} text={pillText(i)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pager paged={paged} href={pageHref(base, { show: show === 'all' ? undefined : show, q: sp.q || undefined })} noun="savings" label="Pages of savings" />
      </section>
    </>,
  );
}

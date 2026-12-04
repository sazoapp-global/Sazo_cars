import { roleLabel } from '@/lib/roles';
import { formatUgx } from '@sazo/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { AppFrame } from '@/components/app-frame/app-frame';
import { api, isSignedIn } from '@/lib/api';
import type { Me, MyOrganisation } from '@/lib/types';
import { Icon } from '@/components/icon';
import { DashCard, Pill, SalesChart, longDate, monthName } from '../../dashboard-bits';

export const metadata: Metadata = { title: 'Dashboard', robots: { index: false } };

interface DueSoon {
  planId: string; car: { name: string; plate: string | null }; buyer: { name: string | null }; state: string; daysLate: number; lateUgx: number;
  next: { seq: number; dueOn: string; owingUgx: number; status: string } | null;
}
interface Dashboard {
  manager: boolean; month: string;
  stock: { count: number; olderThanDays: number; older: number };
  soldThisMonth: { cars: number; valueUgx?: number; onInstalments?: number };
  enquiries: { open: number; waiting: number; viewings: number };
  mySales: { thisMonth: number; thisYear: number };
  shareLinks: number;
  monthly: { month: string; cars: number; valueUgx?: number }[];
  payments?: { owedUgx: number; owingSales: number; lateUgx: number; lateBuyers: number; dueSoon: DueSoon[] };
  commissions?: { toApprove: number; amountUgx: number };
}

/** The dashboard's Today view (D-194), for managers and finance. */
type Call =
  | { kind: 'late' | 'due_today'; planId: string; name: string | null; phone: string | null; car: string; seq: number | null; of: number; amountUgx: number; dueOn: string | null; days: number }
  | { kind: 'drifting'; savingId: string; name: string | null; phone: string | null; car: string | null; percent: number; days: number; savedUgx: number };
interface Today {
  headline: { tracked: number; onTrack: number; toCall: number };
  calls: Call[];
  ready: { savingId: string; name: string | null; phone: string | null; car: { name: string; plate: string | null } | null; goalKind: 'deposit' | 'full_price'; savedUgx: number }[];
  owed: {
    owedUgx: number; collectedThisMonthUgx: number; dueThisMonthUgx: number; savingsHeldUgx: number;
    late: Record<'d1to30' | 'd31to60' | 'd61to90' | 'over90', { buyers: number; amountUgx: number }>;
  };
}
const CALLS_SHOWN = 5;
const waLink = (phone: string) => `https://wa.me/${phone.replace(/\D/g, '')}`;
function callLines(c: Call): [string, string] {
  if (c.kind === 'drifting') return [c.car ? `Saving for a ${c.car}` : 'Saving, car chosen later', `Nothing in for ${c.days} days. ${c.percent}% saved.`];
  const which = c.seq === 0 ? 'Deposit' : c.seq !== null ? `Instalment ${c.seq} of ${c.of}` : 'Payment';
  return [`${which}, ${c.car}`, c.kind === 'late' ? `${formatUgx(c.amountUgx)} is overdue${c.dueOn ? `, due ${longDate(c.dueOn)}` : ''}. ${c.days} ${c.days === 1 ? 'day' : 'days'} late.` : `${formatUgx(c.amountUgx)} is due today.`];
}

const greeting = () => {
  const h = (new Date().getUTCHours() + 3) % 24; // Kampala
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
};
/** Messages shown when another page sends someone here (fixed texts: nothing from the address is shown). */
const ERRORS: Record<string, string> = { managers_only: 'Payments is for managers of this business. Ask a manager if a buyer has paid or owes money.' };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The dealer's first page (D-146): cards that open each part of the console, and sales by month. */
export default async function DealerDashboard({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ chart?: string; error?: string; calls?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  if (!(await isSignedIn())) redirect(`/sign-in?next=/dealer/${id}/dashboard`);
  const org = (await api<MyOrganisation[]>('/me/organisations', { auth: true })).find((o) => o.id === id);
  if (!org || org.type !== 'dealer') notFound();
  if (org.status !== 'approved') redirect(`/dealer/${id}`);
  const as = { auth: true, headers: { 'X-Organisation-Id': id } };
  const [d, me] = await Promise.all([api<Dashboard>('/dealer/dashboard', as), api<Me>('/me', { auth: true }).catch(() => undefined)]);
  // Managers and finance see the money (D-194): who to call today, savers ready to buy, and what is owed.
  const t = d.manager ? await api<Today>('/dealer/today', as).catch(() => undefined) : undefined;
  const calls = t ? (sp.calls === 'all' ? t.calls : t.calls.slice(0, CALLS_SHOWN)) : [];
  const show = d.manager && sp.chart !== 'cars' ? 'value' : 'cars';
  const month = monthName(d.month);
  const base = `/dealer/${id}`;
  const firstName = me?.displayName.split(' ').at(-1) ?? '';

  return (
    <AppFrame workspace="dealer" org={id} viewer={{ platformRoles: [], orgRole: org.role, approved: true }} business={{ name: org.tradingName ?? org.legalName, approved: true }}
      person={me ? { name: me.displayName, role: roleLabel(org.role) } : undefined}
      badges={{ enquiries: d.enquiries.waiting, ...(d.payments?.lateBuyers ? { payments: d.payments.lateBuyers } : {}) }}>
      <div>
        <h1 className="font-display text-2xl font-extrabold tracking-tight md:text-3xl">{greeting()}{firstName ? `, ${firstName}` : ''}</h1>
        <p className="mt-1 text-muted">{org.tradingName ?? org.legalName} at a glance. Click a card to open it.{d.manager ? '' : ' Money amounts are for managers and finance.'}</p>
      </div>
      {sp.error && ERRORS[sp.error] && <p role="alert" className="rounded-lg border border-warn-line bg-warn-fill p-3 font-semibold text-warn-text">{ERRORS[sp.error]}</p>}

      {t && (
        <>
          <p role="status" className="flex items-center gap-3 rounded-[14px] bg-primary p-4 font-display text-lg font-bold text-white">
            <Icon name={t.headline.toCall ? 'call' : 'verified_user'} size={26} className="shrink-0 text-lime" />
            {t.headline.tracked === 0 ? 'No buyers are paying or saving with you yet.'
              : `${t.headline.onTrack} of ${plural(t.headline.tracked, 'buyer')} ${t.headline.onTrack === 1 ? 'is' : 'are'} on track.${t.headline.toCall ? ` ${plural(t.headline.toCall, 'person', 'people')} to call today.` : ' Nobody to call today.'}`}
          </p>
          <div className="grid gap-4 xl:grid-cols-[1.6fr_1fr]">
            <section aria-labelledby="calls-h" className="rounded-[14px] border border-line bg-card p-4 md:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="calls-h" className="font-display text-lg font-bold">Today&apos;s calls</h2>
                {t.calls.length > CALLS_SHOWN && (sp.calls === 'all'
                  ? <Link href={`${base}/dashboard`} className="btn-soft">Show the first {CALLS_SHOWN}</Link>
                  : <Link href={`${base}/dashboard?calls=all`} className="btn-soft">See all {t.calls.length}</Link>)}
              </div>
              <p className="mt-1 text-sm text-muted">Late payments first, then payments due today, then savers with no money in for 30 days.</p>
              {calls.length === 0 ? <p className="mt-3 rounded-lg bg-ok-fill p-3 text-sm font-semibold text-ok-text">Nobody needs a call today.</p> : (
                <ul className="mt-2 divide-y divide-line">
                  {calls.map((c) => {
                    const [what, why] = callLines(c);
                    const href = c.kind === 'drifting' ? `${base}/savings?s=${c.savingId}` : `${base}/payments?plan=${c.planId}`;
                    return (
                      <li key={c.kind === 'drifting' ? c.savingId : c.planId} className="flex flex-wrap items-center gap-3 py-3">
                        <Link href={href} className="min-w-0 flex-1 hover:text-primary-container">
                          <span className="flex flex-wrap items-center gap-2"><span className="font-semibold">{c.name ?? 'Buyer'}</span><Pill state={c.kind} /></span>
                          <span className="block text-sm text-muted">{what}</span>
                          <span className="block text-sm">{why}</span>
                        </Link>
                        {c.phone && (
                          <span className="flex gap-2">
                            <a href={`tel:${c.phone}`} className="btn-soft"><Icon name="call" size={16} />Call</a>
                            <a href={waLink(c.phone)} target="_blank" rel="noopener noreferrer" className="btn-soft"><Icon name="chat" size={16} />WhatsApp</a>
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
            <div className="grid content-start gap-4">
              <section aria-labelledby="ready-h" className="rounded-[14px] border border-line bg-card p-4 md:p-5">
                <h2 id="ready-h" className="font-display text-lg font-bold">Ready to buy</h2>
                <p className="mt-1 text-sm text-muted">Savers who reached their goal.</p>
                {t.ready.length === 0 ? <p className="mt-3 text-sm text-muted">Nobody yet.</p> : (
                  <ul className="mt-2 divide-y divide-line">
                    {t.ready.map((r) => (
                      <li key={r.savingId} className="py-3">
                        <span className="block font-semibold">{r.name ?? 'Saver'}</span>
                        <span className="block text-sm">{r.car ? `${r.car.name}${r.car.plate ? ` · ${r.car.plate}` : ''} · held` : 'Car chosen at the sale'}</span>
                        <span className="block text-sm text-muted">{r.goalKind === 'deposit' ? 'Deposit' : 'Full price'} saved, {formatUgx(r.savedUgx)}</span>
                        <Link href={`${base}/savings?s=${r.savingId}`} className="btn-soft mt-2"><Icon name="sell" size={16} />Sell the car</Link>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <section aria-labelledby="owed-h" className="rounded-[14px] border border-line bg-card p-4 md:p-5">
                <h2 id="owed-h" className="font-display text-lg font-bold">Money owed to you</h2>
                <dl className="mt-2 divide-y divide-line text-sm">
                  {([
                    ['Still owed on sales', formatUgx(t.owed.owedUgx)],
                    ['Collected this month', `${formatUgx(t.owed.collectedThisMonthUgx)} of ${formatUgx(t.owed.dueThisMonthUgx)} due`],
                    ['Late 1 to 30 days', t.owed.late.d1to30],
                    ['Late 31 to 60 days', t.owed.late.d31to60],
                    ['Late 61 to 90 days', t.owed.late.d61to90],
                    ['Late over 90 days', t.owed.late.over90],
                    ['Held as savings', formatUgx(t.owed.savingsHeldUgx)],
                  ] as [string, string | { buyers: number; amountUgx: number }][]).map(([k, v]) => (
                    <div key={k} className="flex justify-between gap-3 py-2">
                      <dt className="text-muted">{k}</dt>
                      <dd className="text-right font-bold tabular-nums">{typeof v === 'string' ? v : v.buyers ? `${plural(v.buyers, 'buyer')} · ${formatUgx(v.amountUgx)}` : 'None'}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            </div>
          </div>
        </>
      )}

      <section aria-label="Summary" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <DashCard href={base} icon="storefront" label="Cars in stock" value={String(d.stock.count)}
          sub={d.stock.older ? `${d.stock.older} over ${d.stock.olderThanDays} days` : `None over ${d.stock.olderThanDays} days`} />
        <DashCard href={`${base}?show=sold&month=${d.month}`} icon="sell" label={`Sold in ${month}`} value={plural(d.soldThisMonth.cars, 'car')} tone="lime"
          sub={d.manager ? `${formatUgx(d.soldThisMonth.valueUgx ?? 0)}${d.soldThisMonth.onInstalments ? ` · ${d.soldThisMonth.onInstalments} on instalments` : ''}` : `${d.mySales.thisMonth} sold by you`} />
        <DashCard href={`${base}/enquiries`} icon="forum" label="Open enquiries" value={String(d.enquiries.open)}
          sub={d.enquiries.waiting ? `${d.enquiries.waiting} new, not yet answered` : 'All answered'} />
        {d.manager && d.payments ? (
          <>
            <DashCard href={`${base}/payments?show=owing`} icon="savings" label="Still owed to you" value={formatUgx(d.payments.owedUgx)}
              sub={d.payments.owingSales ? `on ${plural(d.payments.owingSales, 'sale')}` : 'Nothing owed'} />
            <DashCard href={`${base}/payments?show=late`} icon="warning" label="Late payments" value={String(d.payments.lateBuyers)}
              sub={d.payments.lateUgx ? `${formatUgx(d.payments.lateUgx)} overdue` : 'None late'} tone={d.payments.lateBuyers ? 'bad' : undefined} />
            {org.role === 'org_manager' ? (
              <DashCard href={`${base}/commissions`} icon="handshake" label="Commission to approve" value={String(d.commissions?.toApprove ?? 0)}
                sub={d.commissions?.toApprove ? `${formatUgx(d.commissions.amountUgx)} to brokers` : 'Nothing waiting'} />
            ) : (
              <DashCard href={`${base}/savings`} icon="savings" label="Held as savings" value={formatUgx(t?.owed.savingsHeldUgx ?? 0)} sub={`${plural(t?.ready.length ?? 0, 'saver')} ready to buy`} />
            )}
          </>
        ) : (
          <>
            <DashCard href={`${base}/enquiries?stage=viewing`} icon="calendar_month" label="Viewings" value={String(d.enquiries.viewings)} sub="Enquiries at the viewing stage" />
            <DashCard href={`${base}?shared=1`} icon="share" label="Shared links" value={String(d.shareLinks)} sub="Links buyers can open" />
            <DashCard href={`${base}?show=sold&mine=1&year=${d.month.slice(0, 4)}`} icon="star" label="Your sales this year" value={plural(d.mySales.thisYear, 'car')} />
          </>
        )}
      </section>

      <div className={`grid gap-4 ${d.manager ? 'xl:grid-cols-[1.6fr_1fr]' : ''}`}>
        <section aria-labelledby="sales-h" className="rounded-[14px] border border-line bg-card p-4 md:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="sales-h" className="font-display text-lg font-bold">{d.manager ? 'Sales by month' : 'Cars sold by month'}</h2>
            {d.manager && (
              <nav aria-label="Show" className="flex rounded-lg bg-soft p-1 text-sm font-semibold">
                <Link href={`${base}/dashboard`} aria-current={show === 'value' ? 'true' : undefined} className={`rounded-md px-3 py-1 ${show === 'value' ? 'bg-card text-primary-container shadow-sm' : 'text-muted'}`}>Value (UGX)</Link>
                <Link href={`${base}/dashboard?chart=cars`} aria-current={show === 'cars' ? 'true' : undefined} className={`rounded-md px-3 py-1 ${show === 'cars' ? 'bg-card text-primary-container shadow-sm' : 'text-muted'}`}>Cars sold</Link>
              </nav>
            )}
          </div>
          <p className="mt-1 text-xs text-muted">Last 12 months{show === 'value' ? '. The number on each bar is the cars sold' : ''}. This month in lime.</p>
          <SalesChart monthly={d.monthly} show={show} />
        </section>

        {d.manager && d.payments && (
          <section aria-labelledby="due-h" className="rounded-[14px] border border-line bg-card p-4 md:p-5">
            <h2 id="due-h" className="font-display text-lg font-bold">Late and due soon</h2>
            <p className="text-xs text-muted">Buyers who agreed get an SMS before and on the due date.</p>
            {d.payments.dueSoon.length === 0 ? <p className="mt-3 text-sm text-muted">Nothing late or due in the next 7 days.</p> : (
              <ul className="mt-2 divide-y divide-line">
                {d.payments.dueSoon.map((p) => (
                  <li key={p.planId}>
                    <Link href={`${base}/payments?plan=${p.planId}`} className="flex items-start justify-between gap-3 py-2.5 hover:text-primary-container">
                      <span className="min-w-0">
                        <span className="block truncate font-semibold">{p.car.name}{p.car.plate ? ` · ${p.car.plate}` : ''}</span>
                        <span className="block truncate text-xs text-muted">{p.buyer.name ?? 'Buyer'}{p.next ? ` · due ${longDate(p.next.dueOn)}` : ''}</span>
                      </span>
                      <span className="shrink-0 text-right">
                        <Pill state={p.state === 'late' ? 'late' : 'due_soon'} text={p.state === 'late' ? `${plural(p.daysLate, 'day')} late` : 'Due soon'} />
                        <span className="block font-bold tabular-nums">{formatUgx(p.state === 'late' ? p.lateUgx : p.next?.owingUgx ?? 0)}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    </AppFrame>
  );
}

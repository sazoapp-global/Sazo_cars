'use client';
// Buyer savings forms (D-194): start a saving, and sell the car when the goal is reached. Figures are worked out as
// you type; SAZO checks them again when the form is sent.
import { formatUgx } from '@sazo/contracts';
import { useState } from 'react';
import { Icon } from '@/components/icon';
import { sellFromSaving, startSaving } from './savings-actions';

export interface CarChoice { stockId: string; name: string; plate: string | null; kind: string | null; askingPriceUgx: number | null }
const METHODS: [string, string][] = [['cash', 'Cash'], ['mtn_momo', 'MTN MoMo'], ['airtel_money', 'Airtel Money'], ['bank', 'Bank']];
const num = (s: string) => Number(s.replace(/[^\d]/g, '')) || 0;
const nice = (s: string) => { const n = num(s); return n ? n.toLocaleString('en-US') : ''; };
const kampalaToday = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
function nextMonth(day: string) {
  const d = new Date(`${day}T12:00:00Z`);
  const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, 12));
  const last = new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth() + 1, 0, 12)).getUTCDate();
  m.setUTCDate(Math.min(d.getUTCDate(), last));
  return m.toISOString().slice(0, 10);
}
/** The balance split equally, rounded down to the thousand; the last payment takes what is left (as SAZO does). */
function monthly(total: number, months: number) {
  const each = Math.floor(total / months / 1000) * 1000;
  return { each, last: total - each * (months - 1) };
}

function Chips({ name, options, value, onChange, label }: { name: string; options: [string, string][]; value: string; onChange: (v: string) => void; label: string }) {
  return (
    <fieldset>
      <legend className="label">{label}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map(([v, l]) => (
          <label key={v} className={`cursor-pointer rounded-full border-2 px-3 py-1.5 text-sm font-semibold ${value === v ? 'border-primary-container bg-soft text-primary-container' : 'border-line text-ink'}`}>
            <input type="radio" name={name} value={v} checked={value === v} onChange={() => onChange(v)} className="sr-only" />{l}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const carLine = (c: CarChoice) => [c.kind, c.plate, c.askingPriceUgx ? formatUgx(c.askingPriceUgx, false) : null].filter(Boolean).join(' · ');

export function StartSavingForm({ org, cars, minDepositPercent, minOpenUgx }: { org: string; cars: CarChoice[]; minDepositPercent: number | null; minOpenUgx: number | null }) {
  const [forWhat, setFor] = useState(cars.length ? 'car' : 'amount');
  const [carId, setCar] = useState(cars[0]?.stockId ?? '');
  const [goalKind, setGoalKind] = useState('deposit');
  const car = cars.find((c) => c.stockId === carId);
  const price = forWhat === 'car' ? car?.askingPriceUgx ?? 0 : 0;
  const suggested = price ? (goalKind === 'full_price' ? price : minDepositPercent ? Math.ceil((price * minDepositPercent) / 100 / 1000) * 1000 : 0) : 0;
  const [goalTyped, setGoal] = useState<string | null>(null);
  const goal = goalTyped === null ? (suggested ? suggested.toLocaleString('en-US') : '') : goalTyped;
  const [first, setFirst] = useState('');
  const [method, setMethod] = useState('cash');
  const [channels, setChannels] = useState('both');
  const g = num(goal);
  const f = num(first);
  const pick = (fn: () => void) => { fn(); setGoal(null); };

  return (
    <form action={startSaving} className="grid items-start gap-5 xl:grid-cols-[1fr_380px]">
      <input type="hidden" name="org" value={org} />
      <div className="space-y-5">
        <section className="card p-5">
          <h2 className="font-display text-lg font-bold">The saver</h2>
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <div><label htmlFor="sv-surname" className="label">Surname</label><input id="sv-surname" name="surname" required autoComplete="off" className="field" /></div>
            <div><label htmlFor="sv-given" className="label">Given name</label><input id="sv-given" name="given" required autoComplete="off" className="field" /></div>
            <div><div><label htmlFor="sv-phone" className="label">Phone number</label><input id="sv-phone" name="phone" required type="tel" inputMode="tel" placeholder="0772 123 456" className="field" /></div>
              <p className="mt-1 text-xs text-muted">Receipts and progress go to this number.</p></div>
            <div><div><label htmlFor="sv-nin" className="label">National ID number (NIN)</label><input id="sv-nin" name="nin" required maxLength={14} autoComplete="off" placeholder="CF12345678ABCD" className="field uppercase" /></div>
              <p className="mt-1 text-xs text-muted">Needed for every saving. Only your business sees it.</p></div>
          </div>
        </section>

        <section className="card p-5">
          <h2 className="font-display text-lg font-bold">What they are saving for</h2>
          <div className="mt-4 space-y-4">
            <Chips name="for" label="Saving for" value={forWhat} onChange={(v) => pick(() => setFor(v))}
              options={[...(cars.length ? [['car', 'A car you have'] as [string, string]] : []), ['amount', 'An amount, car chosen later']]} />
            {forWhat === 'car' && (
              <>
                <div><label htmlFor="sv-car" className="label">Car</label>
                  <select id="sv-car" name="car" value={carId} onChange={(e) => pick(() => setCar(e.target.value))} className="field">
                    {cars.map((c) => <option key={c.stockId} value={c.stockId}>{c.name}{c.plate ? ` · ${c.plate}` : ''}</option>)}
                  </select></div>
                {car && <p className="text-sm text-muted">{carLine(car)}</p>}
                <p className="flex items-start gap-2 rounded-lg bg-lime/30 p-3 text-sm"><Icon name="lock" size={18} className="mt-0.5 shrink-0" />
                  <span><b>The car is held for them.</b> It stays in your cars marked as held, leaves brokers&apos; lists and cannot be sold to anyone else. It goes back on sale if they are refunded.</span></p>
              </>
            )}
            <Chips name="goal_kind" label="The goal" value={goalKind} onChange={(v) => pick(() => setGoalKind(v))} options={[['deposit', 'The deposit'], ['full_price', 'The full price']]} />
            <div className="grid gap-4 md:grid-cols-2">
              <div><div><label htmlFor="sv-goal" className="label">Goal (UGX)</label>
                <input id="sv-goal" name="goal" required inputMode="numeric" value={goal} onChange={(e) => setGoal(nice(e.target.value))} className="field tabular-nums" /></div>
                <p className="mt-1 text-xs text-muted">{price && goalKind === 'deposit' && minDepositPercent ? `${minDepositPercent}% of the price, your lowest deposit. You can change it.`
                  : price && goalKind === 'full_price' ? 'The car’s asking price. You can change it.' : 'The amount they want to save.'}</p></div>
              <div><div><label htmlFor="sv-by" className="label">Hoped for by (optional)</label><input id="sv-by" name="hopedBy" type="date" min={kampalaToday()} className="field" /></div>
                <p className="mt-1 text-xs text-muted">Only a guide. Nothing is late in a saving.</p></div>
            </div>
          </div>
        </section>

        <section className="card p-5">
          <h2 className="font-display text-lg font-bold">First money in</h2>
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <div><div><label htmlFor="sv-amount" className="label">Amount (UGX)</label>
              <input id="sv-amount" name="amount" required inputMode="numeric" value={first} onChange={(e) => setFirst(nice(e.target.value))} className="field tabular-nums" /></div>
              {minOpenUgx ? <p className={`mt-1 text-xs ${f && f < minOpenUgx ? 'font-semibold text-bad-text' : 'text-muted'}`}>Your business asks for at least {formatUgx(minOpenUgx, false)} to open a saving.</p> : null}</div>
            <div><label htmlFor="sv-date" className="label">Date</label><input id="sv-date" name="paidOn" type="date" required max={kampalaToday()} defaultValue={kampalaToday()} className="field" /></div>
          </div>
          <div className="mt-4 space-y-4">
            <Chips name="method" label="How was it paid?" value={method} onChange={setMethod} options={METHODS} />
            <div><label htmlFor="sv-ref" className="label">Reference (optional)</label><input id="sv-ref" name="reference" maxLength={80} placeholder="e.g. MoMo ID or bank slip number" className="field" /></div>
            <Chips name="channels" label="Send receipts and progress by" value={channels} onChange={setChannels} options={[['both', 'SMS and WhatsApp'], ['sms', 'SMS only'], ['whatsapp', 'WhatsApp only']]} />
          </div>
        </section>
      </div>

      <aside className="card p-5 xl:sticky xl:top-20">
        <h2 className="font-display text-lg font-bold">The saving</h2>
        <dl className="mt-3 divide-y divide-line text-sm">
          {([
            ['Car', forWhat === 'car' ? car?.name ?? '' : 'Chosen later'],
            ...(price ? [['Price', formatUgx(price, false)]] : []),
            [`Goal (${goalKind === 'deposit' ? 'deposit' : 'full price'})`, g ? formatUgx(g, false) : ''],
            ['First money in', f ? formatUgx(f, false) : ''],
            ['Still to save', g ? formatUgx(Math.max(0, g - f), false) : ''],
          ] as [string, string][]).map(([k, v]) => <div key={k} className="flex justify-between gap-3 py-2"><dt className="text-muted">{k}</dt><dd className="text-right font-bold tabular-nums">{v}</dd></div>)}
        </dl>
        {g > 0 && (
          <div className="mt-3">
            <div className="h-2 overflow-hidden rounded-full bg-soft-2"><div className="h-full rounded-full bg-primary-container" style={{ width: `${Math.min(100, (f * 100) / g)}%` }} /></div>
            <p className="mt-1 text-xs text-muted">{Math.min(100, Math.floor((f * 100) / g))}% of the goal</p>
          </div>
        )}
        <p className="mt-3 text-xs text-muted">They can be refunded in full at any time. There is no interest and no fee.</p>
        <button className="btn btn-primary mt-4 w-full">Start the saving</button>
      </aside>
    </form>
  );
}

export function SellFromSavingForm({ org, savingId, savedUgx, car, cars }: { org: string; savingId: string; savedUgx: number; car: CarChoice | null; cars: CarChoice[] }) {
  const [carId, setCar] = useState(car?.stockId ?? cars[0]?.stockId ?? '');
  const chosen = car ?? cars.find((c) => c.stockId === carId);
  const [priceTyped, setPrice] = useState<string | null>(null);
  const price = priceTyped ?? (chosen?.askingPriceUgx ? chosen.askingPriceUgx.toLocaleString('en-US') : '');
  const [months, setMonths] = useState('12');
  const [soldOn, setSoldOn] = useState(kampalaToday());
  const p = num(price);
  const balance = Math.max(0, p - savedUgx);
  const m = num(months);
  const split = balance && m ? monthly(balance, m) : undefined;
  return (
    <form action={sellFromSaving} className="space-y-4">
      <input type="hidden" name="org" value={org} /><input type="hidden" name="saving" value={savingId} />
      {car ? <p className="text-sm"><b>{car.name}</b>{car.plate ? ` · ${car.plate}` : ''}</p> : (
        <div><label htmlFor="sl-car" className="label">The car they are buying</label>
          <select id="sl-car" name="car" required value={carId} onChange={(e) => { setCar(e.target.value); setPrice(null); }} className="field">
            {cars.map((c) => <option key={c.stockId} value={c.stockId}>{c.name}{c.plate ? ` · ${c.plate}` : ''}</option>)}
          </select></div>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <div><label htmlFor="sl-price" className="label">Sold for (UGX), private</label>
          <input id="sl-price" name="price" required inputMode="numeric" value={price} onChange={(e) => setPrice(nice(e.target.value))} className="field tabular-nums" /></div>
        <div><label htmlFor="sl-date" className="label">Date</label><input id="sl-date" name="soldOn" type="date" max={kampalaToday()} value={soldOn} onChange={(e) => setSoldOn(e.target.value)} className="field" /></div>
      </div>
      {p > 0 && p < savedUgx && <p role="alert" className="rounded-lg border border-bad-line bg-bad-fill p-3 text-sm font-semibold text-bad-text">The price cannot be less than what they saved, {formatUgx(savedUgx, false)}.</p>}
      {p > 0 && p === savedUgx && <p className="rounded-lg bg-ok-fill p-3 text-sm font-semibold text-ok-text">The savings pay the whole price. Nothing is left to pay.</p>}
      {balance > 0 && p >= savedUgx && (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <div><label htmlFor="sl-months" className="label">Number of months</label><input id="sl-months" name="months" required inputMode="numeric" value={months} onChange={(e) => setMonths(e.target.value.replace(/\D/g, '').slice(0, 3))} className="field tabular-nums" /></div>
            <div><label htmlFor="sl-first" className="label">First due date</label><input id="sl-first" name="firstDueOn" type="date" required min={soldOn} defaultValue={nextMonth(soldOn)} key={soldOn} className="field" /></div>
          </div>
          <dl className="divide-y divide-line rounded-xl border border-line px-3 text-sm">
            {([['Deposit, from savings', formatUgx(savedUgx, false)], ['Balance to pay', formatUgx(balance, false)],
              ['Each month', split ? (split.each === split.last ? formatUgx(split.each, false) : `${formatUgx(split.each, false)}, the last ${formatUgx(split.last, false)}`) : '']] as [string, string][])
              .map(([k, v]) => <div key={k} className="flex justify-between gap-3 py-2"><dt className="text-muted">{k}</dt><dd className="text-right font-bold tabular-nums">{v}</dd></div>)}
          </dl>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="reminders" defaultChecked className="mt-1" />Text the buyer before each due date and if a payment is late</label>
        </>
      )}
      <p className="text-xs text-muted">The saving closes and its money is recorded as paid at the sale, &ldquo;From savings&rdquo;.</p>
      <div className="flex justify-end"><button className="btn btn-primary" disabled={!p || p < savedUgx}><Icon name="sell" />Record the sale</button></div>
    </form>
  );
}

'use server';
// Buyer savings (D-194): every change goes through the API, which checks the person is a manager or finance.
import { redirect } from 'next/navigation';
import { ApiError, api } from '@/lib/api';
import { toE164 } from '@/lib/phone';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NIN = /^C[MF][A-Z0-9]{12}$/;
const METHODS = ['cash', 'mtn_momo', 'airtel_money', 'bank'];
const text = (f: FormData, k: string) => String(f.get(k) ?? '').trim();
const digits = (s: string) => Number(s.replace(/[^\d]/g, ''));
const reason = (err: unknown, fallback: string) => (err instanceof ApiError && err.detail ? err.detail : fallback);
const asDealer = (org: string) => ({ auth: true, headers: { 'X-Organisation-Id': org } });

function ids(form: FormData): { org: string; saving: string } {
  const org = text(form, 'org');
  if (!UUID.test(org)) redirect('/business');
  const saving = text(form, 'saving');
  return { org, saving: UUID.test(saving) ? saving : '' };
}
const to = (org: string, q: Record<string, string>): never => redirect(`/dealer/${org}/savings?${new URLSearchParams(q)}`);
function money(form: FormData, fail: (m: string) => never) {
  const amount = digits(text(form, 'amount'));
  if (!amount) fail('Enter the amount received.');
  const method = text(form, 'method');
  if (!METHODS.includes(method)) fail('Choose how it was paid.');
  return { amountUgx: amount, method, paidOn: text(form, 'paidOn'), ...(text(form, 'reference') ? { reference: text(form, 'reference') } : {}) };
}

/** Start a saving with its first money in. The saver gets a receipt by SMS, WhatsApp or both. */
export async function startSaving(form: FormData) {
  const { org } = ids(form);
  const fail = (error: string): never => to(org, { new: '1', error });
  const surname = text(form, 'surname');
  const given = text(form, 'given');
  const phone = toE164(text(form, 'phone'));
  const nin = text(form, 'nin').toUpperCase().replace(/\s/g, '');
  if (surname.length < 2 || given.length < 1) fail("Enter the saver's surname and given name.");
  if (!phone) fail('Enter a phone number like 0772 123 456.');
  if (!NIN.test(nin)) fail('Enter the National ID number: 14 characters, starting with CM or CF.');
  const forCar = text(form, 'for') === 'car';
  const car = text(form, 'car');
  if (forCar && !UUID.test(car)) fail('Choose the car they are saving for.');
  const goal = digits(text(form, 'goal'));
  if (!goal) fail('Enter the goal amount.');
  const channels = ['sms', 'whatsapp', 'both'].includes(text(form, 'channels')) ? text(form, 'channels') : 'both';
  let id = '';
  try {
    id = (await api<{ savingId: string }>('/dealer/savings', { method: 'POST', ...asDealer(org), body: {
      saver: { name: `${surname} ${given}`, phone, nin }, stockItemId: forCar ? car : null, goalKind: text(form, 'goal_kind') === 'full_price' ? 'full_price' : 'deposit',
      goalUgx: goal, hopedBy: text(form, 'hopedBy') || null, channels, first: money(form, fail),
    } })).savingId;
  } catch (err) { fail(reason(err, 'Could not start the saving.')); }
  to(org, { s: id, done: 'Saving started. The saver was sent a receipt.' });
}

/** Money in: any amount, any time. */
export async function savingMoneyIn(form: FormData) {
  const { org, saving } = ids(form);
  const fail = (error: string): never => to(org, { s: saving, error });
  let receipt = '';
  try {
    receipt = (await api<{ receiptNo: string }>(`/dealer/savings/${saving}/money`, { method: 'POST', ...asDealer(org), body: money(form, fail) })).receiptNo;
  } catch (err) { fail(reason(err, 'Could not save the money in.')); }
  to(org, { s: saving, done: `Saved. Receipt ${receipt} was sent to the saver.` });
}

/** A refund: always everything saved, with a reason. */
export async function refundSaving(form: FormData) {
  const { org, saving } = ids(form);
  const fail = (error: string): never => to(org, { s: saving, error });
  const method = text(form, 'method');
  if (!METHODS.includes(method)) fail('Choose how the money was paid back.');
  if (text(form, 'reason').length < 3) fail('Give the reason for the refund.');
  let receipt = '';
  try {
    receipt = (await api<{ receiptNo: string }>(`/dealer/savings/${saving}/refund`, { method: 'POST', ...asDealer(org), body: {
      method, reason: text(form, 'reason'), ...(text(form, 'reference') ? { reference: text(form, 'reference') } : {}),
    } })).receiptNo;
  } catch (err) { fail(reason(err, 'Could not record the refund.')); }
  to(org, { s: saving, done: `Refunded in full. Receipt ${receipt} was sent to the saver.` });
}

/** Hold another car for the saver, or none (car chosen later). */
export async function moveSavingCar(form: FormData) {
  const { org, saving } = ids(form);
  const fail = (error: string): never => to(org, { s: saving, error });
  const car = text(form, 'car');
  try {
    await api(`/dealer/savings/${saving}/car`, { method: 'POST', ...asDealer(org), body: { stockItemId: UUID.test(car) ? car : null } });
  } catch (err) { fail(reason(err, 'Could not change the car.')); }
  to(org, { s: saving, done: UUID.test(car) ? 'The new car is held for the saver. The old one is back on sale.' : 'No car is held now. The saver chooses at the sale.' });
}

/** The goal is reached: sell the car. The saving pays the whole price, or the deposit of an instalment sale. */
export async function sellFromSaving(form: FormData) {
  const { org, saving } = ids(form);
  const fail = (error: string): never => to(org, { s: saving, error, sell: '1' });
  const price = digits(text(form, 'price'));
  if (!price) fail('Enter the price the car sold for.');
  const months = digits(text(form, 'months'));
  let planId = '';
  try {
    planId = (await api<{ planId: string }>(`/dealer/savings/${saving}/sell`, { method: 'POST', ...asDealer(org), body: {
      salePriceUgx: price, ...(UUID.test(text(form, 'car')) ? { stockItemId: text(form, 'car') } : {}), ...(text(form, 'soldOn') ? { soldOn: text(form, 'soldOn') } : {}),
      ...(months ? { months, firstDueOn: text(form, 'firstDueOn') } : {}), reminders: form.get('reminders') === 'on',
    } })).planId;
  } catch (err) { fail(reason(err, 'Could not record the sale.')); }
  redirect(`/dealer/${org}/payments?${new URLSearchParams({ plan: planId, done: 'Sold. The savings paid for it and the saver was sent a receipt.' })}`);
}

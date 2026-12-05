// GET /open-app?for=garage|inspect: open the SAZO Garage / SAZO Inspect app already signed in as the person signed
// in here (5 Dec 2026). The website asks SAZO for a one-time code and hands it to the app in the address's # part,
// which never leaves the browser; the app swaps it for its own session. Without a sign-in, the app's own log-in shows.
import { NextResponse, type NextRequest } from 'next/server';
import { api, isSignedIn } from '@/lib/api';
import { GARAGE_APP_URL } from '@/lib/garage-app';

export async function GET(req: NextRequest) {
  const kind = req.nextUrl.searchParams.get('for') === 'inspect' ? 'inspect' : 'garage';
  const app = `${GARAGE_APP_URL}/?for=${kind}`;
  if (!(await isSignedIn())) return NextResponse.redirect(app);
  const code = await api<{ code: string }>('/auth/handoff', { method: 'POST', auth: true }).then((r) => r.code).catch(() => undefined);
  return NextResponse.redirect(code ? `${app}#handoff=${code}` : app);
}

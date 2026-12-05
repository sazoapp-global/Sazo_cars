import { useEffect, useState } from 'react';
import { APP_TITLE, appKind } from '../lib/app-kind';
import { kv } from '../lib/db';
import { useOnline } from '../lib/route';

const WEBSITE = import.meta.env.VITE_SAZO_WEB_URL ?? 'http://localhost:3001';

/**
 * One log-in for all of SAZO (5 Dec 2026): the app has no log-in form of its own. It opens the SAZO website's log-in
 * (email and password or phone code, the second step on a new phone, Forgot password), which comes back here already
 * signed in (D-195). Mechanics are still added by their manager; managers register their business on the website.
 */
export function SignIn() {
  const [kind] = useState(() => appKind());
  const title = APP_TITLE[kind ?? 'any'];
  const online = useOnline();
  const [idle, setIdle] = useState(false);
  useEffect(() => { void kv.get<boolean>('signedOutIdle').then((v) => setIdle(!!v)); }, []);
  const login = `${WEBSITE}/sign-in?next=${encodeURIComponent(`/open-app?for=${kind ?? 'garage'}`)}`;

  return (
    <div className="mx-auto max-w-md p-4 pt-10">
      <p className="font-display text-3xl font-extrabold text-primary">{title.name}</p>
      <p className="mt-1 text-muted">{title.line}</p>
      <div className="card mt-6 space-y-4 p-5">
        <h1 className="font-display text-xl font-bold">Log in</h1>
        {idle && <p role="alert" className="rounded-lg border border-warn-line bg-warn-fill p-3 text-sm font-semibold text-warn-text">You were logged out after 4 hours without activity. Your jobs are still on this phone; log in again to carry on.</p>}
        {!online ? (
          <p role="alert" className="rounded-lg border border-warn-line bg-warn-fill p-3 text-sm font-semibold text-warn-text">No signal. Logging in needs the internet once; after that the app works offline.</p>
        ) : <p className="text-sm text-muted">The same log in as the SAZO website: your email and password, or a code to your phone. You come straight back here.</p>}
        <a href={login} className="btn btn-primary w-full" aria-disabled={!online}>Log in to SAZO</a>
        <p className="text-sm text-muted">Mechanics: your manager adds you from the Team screen. Managers register their business on the SAZO website first.</p>
      </div>
    </div>
  );
}

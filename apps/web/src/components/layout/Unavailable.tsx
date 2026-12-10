import { Ban, Bus, ShieldAlert } from 'lucide-react';

/**
 * What visitors see instead of a company's pages when it is suspended or deleted. No reasons,
 * no money matters: only that it is unavailable and who to ask.
 */
export function UnavailablePage({
  kind,
  name,
  contact,
}: {
  kind: 'SUSPENDED' | 'DELETED';
  name?: string | undefined;
  contact?: string | undefined;
}) {
  const suspended = kind === 'SUSPENDED';
  const Icon = suspended ? Bus : Ban;
  return (
    <main
      id="main"
      className={`grid min-h-dvh place-items-center px-4 py-12 ${suspended ? 'bg-gradient-to-br from-sky-50 via-white to-emerald-50 dark:from-slate-950 dark:via-slate-900 dark:to-slate-900' : 'bg-gradient-to-br from-slate-100 via-white to-rose-50 dark:from-slate-950 dark:via-slate-900 dark:to-slate-900'}`}
    >
      <div className="w-full max-w-lg rounded-3xl bg-white p-8 text-center shadow-level3 dark:bg-slate-900">
        <span
          className={`mx-auto grid size-20 place-items-center rounded-full ${suspended ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300' : 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300'}`}
        >
          <Icon aria-hidden="true" className="size-10" strokeWidth={1.6} />
        </span>
        {name && <p className="mt-4 text-sm font-semibold text-slate-500">{name}</p>}
        <h1 className="mt-2 text-2xl font-bold text-slate-900 dark:text-white">
          {suspended
            ? 'This Company Is Temporarily Unavailable'
            : 'This Website Is No Longer Available'}
        </h1>
        <p className="mt-3 text-slate-700 dark:text-slate-300">
          {suspended
            ? "We're sorry, but this company's online system is currently unavailable. Please contact the business administrator for further information."
            : 'The website or service you are trying to access is no longer available. Please contact the business directly if you need further assistance.'}
        </p>
        {contact && (
          <p className="mt-4 text-sm">
            <ShieldAlert aria-hidden="true" className="mr-1 inline size-4" />
            Support:{' '}
            <a
              className="font-medium text-brand-700 dark:text-brand-500"
              href={`mailto:${contact}`}
            >
              {contact}
            </a>
          </p>
        )}
      </div>
    </main>
  );
}

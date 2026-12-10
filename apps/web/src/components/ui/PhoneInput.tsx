import { ChevronDown } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';

interface Country {
  iso: string;
  name: string;
  dial: string;
}
/** Countries first likely for this system, then the rest. Dial codes without the plus. */
export const COUNTRIES: Country[] = [
  { iso: 'SL', name: 'Sierra Leone', dial: '232' },
  { iso: 'LR', name: 'Liberia', dial: '231' },
  { iso: 'GN', name: 'Guinea', dial: '224' },
  { iso: 'GM', name: 'Gambia', dial: '220' },
  { iso: 'SN', name: 'Senegal', dial: '221' },
  { iso: 'GH', name: 'Ghana', dial: '233' },
  { iso: 'NG', name: 'Nigeria', dial: '234' },
  { iso: 'CI', name: "Côte d'Ivoire", dial: '225' },
  { iso: 'ML', name: 'Mali', dial: '223' },
  { iso: 'BF', name: 'Burkina Faso', dial: '226' },
  { iso: 'TG', name: 'Togo', dial: '228' },
  { iso: 'BJ', name: 'Benin', dial: '229' },
  { iso: 'CM', name: 'Cameroon', dial: '237' },
  { iso: 'KE', name: 'Kenya', dial: '254' },
  { iso: 'UG', name: 'Uganda', dial: '256' },
  { iso: 'TZ', name: 'Tanzania', dial: '255' },
  { iso: 'RW', name: 'Rwanda', dial: '250' },
  { iso: 'ET', name: 'Ethiopia', dial: '251' },
  { iso: 'ZA', name: 'South Africa', dial: '27' },
  { iso: 'ZM', name: 'Zambia', dial: '260' },
  { iso: 'ZW', name: 'Zimbabwe', dial: '263' },
  { iso: 'EG', name: 'Egypt', dial: '20' },
  { iso: 'MA', name: 'Morocco', dial: '212' },
  { iso: 'GB', name: 'United Kingdom', dial: '44' },
  { iso: 'IE', name: 'Ireland', dial: '353' },
  { iso: 'FR', name: 'France', dial: '33' },
  { iso: 'DE', name: 'Germany', dial: '49' },
  { iso: 'ES', name: 'Spain', dial: '34' },
  { iso: 'IT', name: 'Italy', dial: '39' },
  { iso: 'NL', name: 'Netherlands', dial: '31' },
  { iso: 'BE', name: 'Belgium', dial: '32' },
  { iso: 'PT', name: 'Portugal', dial: '351' },
  { iso: 'CH', name: 'Switzerland', dial: '41' },
  { iso: 'SE', name: 'Sweden', dial: '46' },
  { iso: 'NO', name: 'Norway', dial: '47' },
  { iso: 'US', name: 'United States', dial: '1' },
  { iso: 'CA', name: 'Canada', dial: '1' },
  { iso: 'BR', name: 'Brazil', dial: '55' },
  { iso: 'IN', name: 'India', dial: '91' },
  { iso: 'CN', name: 'China', dial: '86' },
  { iso: 'AE', name: 'United Arab Emirates', dial: '971' },
  { iso: 'SA', name: 'Saudi Arabia', dial: '966' },
  { iso: 'LB', name: 'Lebanon', dial: '961' },
  { iso: 'TR', name: 'Türkiye', dial: '90' },
  { iso: 'AU', name: 'Australia', dial: '61' },
];
const flag = (iso: string) =>
  String.fromCodePoint(...[...iso].map((c) => 127397 + c.charCodeAt(0)));

/** Splits "+23276123456" into its country and the rest. Longest dial code wins. */
export function splitPhone(value: string): { country: Country; national: string } {
  const digits = value.replace(/\D/g, '');
  if (value.trim().startsWith('+')) {
    const hit = [...COUNTRIES]
      .sort((a, b) => b.dial.length - a.dial.length)
      .find((c) => digits.startsWith(c.dial));
    if (hit) return { country: hit, national: digits.slice(hit.dial.length) };
  }
  return {
    country: COUNTRIES[0]!,
    national: value.startsWith('+') ? digits : digits.replace(/^0+/, ''),
  };
}

/** A phone number is stored as +<country code><number>. Sierra Leone numbers have 8 digits after +232. */
export function phoneProblem(value: string): string | null {
  if (!value) return null;
  const { country, national } = splitPhone(value);
  if (country.dial === '232')
    return national.length === 8 ? null : 'A Sierra Leone number has 8 digits after +232';
  return national.length >= 6 && national.length + country.dial.length <= 15
    ? null
    : 'Enter a valid phone number';
}

/**
 * One phone field for the whole application: a searchable country selector (Sierra Leone, +232, by
 * default) and the number. The value it reports is "+<code><number>", or "" when empty.
 */
export function PhoneInput({
  label,
  value,
  onChange,
  error,
  hint,
  required,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  error?: string | undefined;
  hint?: string | undefined;
  required?: boolean;
}) {
  const id = useId();
  const { country, national } = useMemo(() => splitPhone(value), [value]);
  const [picked, setPicked] = useState<Country>(country);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const box = useRef<HTMLDivElement>(null);
  // An outside change (a form being reset or filled in) is followed.
  useEffect(() => {
    if (value) setPicked(country);
  }, [value, country]);
  useEffect(() => {
    if (!open) return;
    const out = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', out);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', out);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  const emit = (c: Country, digits: string) => {
    const n = digits.replace(/\D/g, '').replace(/^0+/, '');
    onChange(n ? `+${c.dial}${n}` : '');
  };
  const shown = COUNTRIES.filter((c) =>
    `${c.name} ${c.dial} ${c.iso}`
      .toLowerCase()
      .includes(q.trim().toLowerCase().replace(/^\+/, '')),
  );
  return (
    <div className="space-y-1">
      <label
        htmlFor={id}
        className="block text-sm font-semibold text-slate-900 dark:text-slate-100"
      >
        {label}
        {required && <span aria-hidden="true"> *</span>}
      </label>
      <div className="relative flex gap-2" ref={box}>
        <button
          type="button"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-label={`Country code: ${picked.name} +${picked.dial}`}
          onClick={() => setOpen((v) => !v)}
          className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 text-sm dark:border-slate-600 dark:bg-slate-900"
        >
          <span aria-hidden="true" className="text-lg leading-none">
            {flag(picked.iso)}
          </span>
          <span className="tabular">+{picked.dial}</span>
          <ChevronDown aria-hidden="true" className="size-4 text-slate-500" />
        </button>
        <input
          id={id}
          type="tel"
          inputMode="tel"
          autoComplete="tel-national"
          aria-invalid={error ? true : undefined}
          value={national}
          onChange={(e) => emit(picked, e.target.value)}
          className={`block min-h-11 w-full min-w-0 rounded-lg border bg-white px-3 py-2 text-base text-slate-900 dark:bg-slate-900 dark:text-slate-100 ${error ? 'border-red-600' : 'border-slate-300 dark:border-slate-600'}`}
        />
        {open && (
          <div className="absolute left-0 top-12 z-40 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 bg-white p-2 shadow-level3 dark:border-slate-700 dark:bg-slate-900">
            <input
              autoFocus
              aria-label="Search countries"
              placeholder="Search country or code"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              className="mb-2 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm dark:border-slate-600 dark:bg-slate-800"
            />
            <ul role="listbox" aria-label="Countries" className="max-h-60 overflow-y-auto">
              {shown.map((c) => (
                <li key={c.iso} role="option" aria-selected={c.iso === picked.iso}>
                  <button
                    type="button"
                    onClick={() => {
                      setPicked(c);
                      setOpen(false);
                      setQ('');
                      emit(c, national);
                    }}
                    className="flex min-h-10 w-full items-center gap-2 rounded-lg px-2 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <span aria-hidden="true">{flag(c.iso)}</span>
                    <span className="min-w-0 flex-1 truncate">{c.name}</span>
                    <span className="text-slate-500">+{c.dial}</span>
                  </button>
                </li>
              ))}
              {shown.length === 0 && (
                <li className="p-2 text-sm text-slate-500">No country found.</li>
              )}
            </ul>
          </div>
        )}
      </div>
      {hint && !error && <p className="text-xs text-slate-700 dark:text-slate-300">{hint}</p>}
      {error && (
        <p role="alert" className="text-xs text-red-700 dark:text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}

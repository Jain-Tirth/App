import { useEffect, useState } from 'react';
import { opsApi } from '../api';
import { Section, labelClass, selectClass } from '../components/AdminPageShell';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Textarea } from '../components/ui/textarea';
import { describeOpsError } from '../errors/messages';
import type { ActionResult } from '../lib/useAdminAction';
import { PRICE_INTERVALS, type Plan, type PriceInterval, type SellerDetails } from '../opsTypes';

type Run = <T>(action: () => Promise<T>, success?: string) => Promise<ActionResult<T>>;

/** Same rule as the server (SellerDto): empty, or a 15-character GSTIN. */
export const GSTIN = /^([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])?$/;

const INTERVAL_LABEL: Record<PriceInterval, string> = { month: 'Monthly', quarter: 'Quarterly', halfYear: 'Half-yearly', year: 'Yearly' };
const DEFAULT_DAYS: Record<PriceInterval, number> = { month: 30, quarter: 90, halfYear: 180, year: 365 };

/** Rupees as typed ("499" or "499.50") to paise, or null when it is not a positive amount with at most two decimals. */
export function toPaise(text: string): number | null {
  const value = text.trim();
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(value)) return null;
  const paise = Math.round(Number(value) * 100);
  return paise >= 1 && paise <= 10_000_000 ? paise : null;
}

/**
 * A new price for a paid plan. Prices are never edited: a new one is added (hidden), checked in the table,
 * switched on, and the old one switched off, so invoices already issued keep their price.
 */
export function AddPriceForm({ token, plans, busy, run, onCreated }: { token: string; plans: Plan[]; busy: boolean; run: Run; onCreated: () => Promise<void> }) {
  const paid = plans.filter((plan) => plan.code !== 'free');
  const [planCode, setPlanCode] = useState('');
  const [amount, setAmount] = useState('');
  const [interval, setInterval] = useState<PriceInterval>('month');
  const [days, setDays] = useState(String(DEFAULT_DAYS.month));
  const [taxRate, setTaxRate] = useState('18');
  const [taxIncluded, setTaxIncluded] = useState(true);
  const chosen = planCode || paid[0]?.code || '';

  const paise = toPaise(amount);
  const dayCount = Number(days);
  const rate = Number(taxRate);
  const valid = chosen !== '' && paise !== null && Number.isInteger(dayCount) && dayCount >= 1 && dayCount <= 3660 && taxRate.trim() !== '' && rate >= 0 && rate <= 100;

  async function submit() {
    if (!valid || paise === null) return;
    const result = await run(
      async () => {
        await opsApi.createPrice(token, chosen, { amountMinor: paise, interval, durationDays: dayCount, taxRate: rate, taxIncluded, isActive: false });
        await onCreated();
      },
      'Price added, hidden. Switch it on in the table when it is right.',
    );
    if (result.ok) setAmount('');
  }

  return (
    <Section title="Add a price" testId="billing-add-price">
      <p className="text-sm text-neutral-300">New prices start hidden. Prices are never edited, so invoices already issued keep theirs.</p>
      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label className={labelClass}>
          Plan
          <select data-testid="price-plan" className={`${selectClass} block w-full`} value={chosen} onChange={(event) => setPlanCode(event.target.value)}>
            {paid.map((plan) => (
              <option key={plan.code} value={plan.code}>
                {plan.name.en ?? plan.code}
              </option>
            ))}
          </select>
        </label>
        <label className={labelClass}>
          Amount in rupees
          <Input data-testid="price-amount" inputMode="decimal" value={amount} maxLength={10} placeholder="499" aria-invalid={amount !== '' && paise === null} onChange={(event) => setAmount(event.target.value)} />
        </label>
        <label className={labelClass}>
          Billing period
          <select
            data-testid="price-interval"
            className={`${selectClass} block w-full`}
            value={interval}
            onChange={(event) => {
              const next = event.target.value as PriceInterval;
              setInterval(next);
              setDays(String(DEFAULT_DAYS[next]));
            }}
          >
            {PRICE_INTERVALS.map((value) => (
              <option key={value} value={value}>
                {INTERVAL_LABEL[value]}
              </option>
            ))}
          </select>
        </label>
        <label className={labelClass}>
          Days of membership
          <Input data-testid="price-days" inputMode="numeric" value={days} maxLength={4} onChange={(event) => setDays(event.target.value)} />
        </label>
        <label className={labelClass}>
          GST rate (%)
          <Input data-testid="price-tax" inputMode="decimal" value={taxRate} maxLength={5} onChange={(event) => setTaxRate(event.target.value)} />
        </label>
        <label className="flex items-center gap-2 self-end text-sm text-neutral-300">
          <input data-testid="price-tax-included" type="checkbox" checked={taxIncluded} onChange={(event) => setTaxIncluded(event.target.checked)} />
          The amount already includes GST
        </label>
        <div className="sm:col-span-2">
          <Button type="submit" data-testid="price-add" disabled={busy || !valid}>
            Add price
          </Button>
        </div>
      </form>
    </Section>
  );
}

/** The seller printed on every tax invoice. Changing it affects invoices issued from now on only. */
export function SellerForm({ token, busy, run }: { token: string; busy: boolean; run: Run }) {
  const [seller, setSeller] = useState<SellerDetails | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Loaded on its own, not through run(): run() takes one call at a time and the page's own load runs alongside.
  useEffect(() => {
    let cancelled = false;
    opsApi.seller(token).then(
      (value) => {
        if (!cancelled) setSeller(value);
      },
      (caught: unknown) => {
        if (!cancelled) setLoadError(describeOpsError(caught));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [token]);

  const gstinValid = seller !== null && GSTIN.test(seller.gstin);
  const valid = seller !== null && seller.legalName.trim() !== '' && seller.address.trim() !== '' && seller.state.trim() !== '' && gstinValid;
  const set = (field: keyof SellerDetails) => (value: string) => setSeller((current) => (current ? { ...current, [field]: value } : current));

  async function save() {
    if (!seller || !valid) return;
    const body = { legalName: seller.legalName.trim(), address: seller.address.trim(), state: seller.state.trim(), gstin: seller.gstin.trim() };
    const result = await run(() => opsApi.setSeller(token, body), 'Seller details saved. New invoices show them.');
    if (result.ok) setSeller(result.value);
  }

  return (
    <Section title="Seller details on invoices" testId="billing-seller">
      {seller === null ? (
        <p className="text-sm text-neutral-300" role={loadError ? 'alert' : undefined} data-testid="seller-load">
          {loadError ?? 'Loading...'}
        </p>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label className={labelClass}>
            Legal name
            <Input data-testid="seller-name" value={seller.legalName} maxLength={160} onChange={(event) => set('legalName')(event.target.value)} />
          </label>
          <label className={labelClass}>
            Address
            <Textarea data-testid="seller-address" value={seller.address} maxLength={400} rows={2} onChange={(event) => set('address')(event.target.value)} />
          </label>
          <label className={labelClass}>
            State
            <Input data-testid="seller-state" value={seller.state} maxLength={60} onChange={(event) => set('state')(event.target.value)} />
          </label>
          <label className={labelClass}>
            GSTIN (leave empty if not registered)
            <Input
              data-testid="seller-gstin"
              value={seller.gstin}
              maxLength={15}
              aria-invalid={!gstinValid}
              onChange={(event) => set('gstin')(event.target.value.toUpperCase().trim())}
            />
          </label>
          {!gstinValid ? <p className="text-xs text-neutral-300">A GSTIN has 15 characters, like 24ABCDE1234F1Z5.</p> : null}
          <Button type="submit" data-testid="seller-save" disabled={busy || !valid}>
            Save seller details
          </Button>
        </form>
      )}
    </Section>
  );
}

import { useEffect, useState } from 'react';
import { opsApi } from '../api';
import { Section, labelClass, selectClass } from '../components/AdminPageShell';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { describeOpsError } from '../errors/messages';
import type { ActionResult } from '../lib/useAdminAction';
import type { Coupon, Plan, ReferralSummary } from '../opsTypes';
import { toPaise } from './BillingForms';

type Run = <T>(action: () => Promise<T>, success?: string) => Promise<ActionResult<T>>;

const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const COUPON_CODE = /^[A-Za-z0-9][A-Za-z0-9_-]{2,29}$/;

export function describeCoupon(c: Pick<Coupon, 'kind' | 'value'>): string {
  return c.kind === 'percent' ? `${c.value}% off` : `${rupees(c.value)} off`;
}

/** Coupons (spec/09 section 10): code, discount, validity, usage limit and plan scope. Every change is audited on the server. */
export function CouponsSection({ token, plans, busy, run }: { token: string; plans: Plan[]; busy: boolean; run: Run }) {
  const paid = plans.filter((plan) => plan.code !== 'free');
  const [coupons, setCoupons] = useState<Coupon[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [kind, setKind] = useState<'percent' | 'amount'>('percent');
  const [value, setValue] = useState('');
  const [planCode, setPlanCode] = useState('');
  const [until, setUntil] = useState('');
  const [limit, setLimit] = useState('');

  const refresh = async () => setCoupons((await opsApi.coupons(token)).coupons);
  useEffect(() => {
    opsApi.coupons(token).then(
      (r) => setCoupons(r.coupons),
      (err) => setLoadError(describeOpsError(err)),
    );
  }, [token]);

  const percent = Number(value);
  const amountPaise = kind === 'amount' ? toPaise(value) : null;
  const limitCount = limit.trim() === '' ? undefined : Number(limit);
  const valid =
    COUPON_CODE.test(code.trim()) &&
    (kind === 'percent' ? Number.isInteger(percent) && percent >= 1 && percent <= 90 : amountPaise !== null) &&
    (limitCount === undefined || (Number.isInteger(limitCount) && limitCount >= 1));

  async function create() {
    if (!valid) return;
    const result = await run(async () => {
      await opsApi.createCoupon(token, {
        code: code.trim(),
        kind,
        value: kind === 'percent' ? percent : (amountPaise as number),
        ...(planCode ? { planCodes: [planCode] } : {}),
        ...(until ? { validUntil: new Date(`${until}T23:59:59`).toISOString() } : {}),
        ...(limitCount !== undefined ? { maxRedemptions: limitCount } : {}),
      });
      await refresh();
    }, 'Coupon created.');
    if (result.ok) {
      setCode('');
      setValue('');
      setLimit('');
      setUntil('');
    }
  }

  async function toggle(coupon: Coupon) {
    await run(async () => {
      await opsApi.setCouponActive(token, coupon.id, !coupon.isActive);
      await refresh();
    }, coupon.isActive ? 'Coupon switched off.' : 'Coupon switched on.');
  }

  return (
    <Section title="Coupons" testId="billing-coupons">
      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <label className={labelClass}>
          Code
          <Input data-testid="coupon-code" value={code} maxLength={30} placeholder="DIWALI20" aria-invalid={code !== '' && !COUPON_CODE.test(code.trim())} onChange={(e) => setCode(e.target.value)} />
        </label>
        <label className={labelClass}>
          Discount type
          <select data-testid="coupon-kind" className={`${selectClass} block w-full`} value={kind} onChange={(e) => setKind(e.target.value as 'percent' | 'amount')}>
            <option value="percent">Percent off</option>
            <option value="amount">Rupees off</option>
          </select>
        </label>
        <label className={labelClass}>
          {kind === 'percent' ? 'Percent (1 to 90)' : 'Rupees off'}
          <Input data-testid="coupon-value" inputMode="decimal" value={value} maxLength={10} onChange={(e) => setValue(e.target.value)} />
        </label>
        <label className={labelClass}>
          Plan
          <select data-testid="coupon-plan" className={`${selectClass} block w-full`} value={planCode} onChange={(e) => setPlanCode(e.target.value)}>
            <option value="">All paid plans</option>
            {paid.map((plan) => (
              <option key={plan.code} value={plan.code}>
                {plan.name.en ?? plan.code}
              </option>
            ))}
          </select>
        </label>
        <label className={labelClass}>
          Valid until (optional)
          <Input data-testid="coupon-until" type="date" value={until} onChange={(e) => setUntil(e.target.value)} />
        </label>
        <label className={labelClass}>
          Total uses (optional)
          <Input data-testid="coupon-limit" inputMode="numeric" value={limit} maxLength={7} onChange={(e) => setLimit(e.target.value)} />
        </label>
        <div className="sm:col-span-2">
          <Button type="submit" data-testid="coupon-create" disabled={busy || !valid}>
            Create coupon
          </Button>
        </div>
      </form>

      {loadError ? (
        <p role="alert" className="text-sm text-red-300">
          {loadError}
        </p>
      ) : coupons === null ? (
        <p className="text-sm text-neutral-300">Loading...</p>
      ) : coupons.length === 0 ? (
        <p className="text-sm text-neutral-300" data-testid="coupons-empty">
          No coupons yet.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm" data-testid="coupons-table">
            <thead>
              <tr className="text-neutral-300">
                <th className="py-1 pr-3">Code</th>
                <th className="py-1 pr-3">Discount</th>
                <th className="py-1 pr-3">Plan</th>
                <th className="py-1 pr-3">Used</th>
                <th className="py-1 pr-3">Given</th>
                <th className="py-1 pr-3">Status</th>
                <th className="py-1" />
              </tr>
            </thead>
            <tbody>
              {coupons.map((c) => (
                <tr key={c.id} className="border-t border-neutral-700" data-testid="coupon-row">
                  <td className="py-1.5 pr-3 font-mono">{c.code}</td>
                  <td className="py-1.5 pr-3">{describeCoupon(c)}</td>
                  <td className="py-1.5 pr-3">{c.planCodes?.join(', ') || 'All'}</td>
                  <td className="py-1.5 pr-3">
                    {c.redemptions}
                    {c.maxRedemptions ? ` / ${c.maxRedemptions}` : ''}
                  </td>
                  <td className="py-1.5 pr-3">{rupees(c.discountGivenMinor)}</td>
                  <td className="py-1.5 pr-3">{c.isActive ? 'On' : 'Off'}</td>
                  <td className="py-1.5">
                    <Button size="sm" variant="outline" data-testid="coupon-toggle" disabled={busy} onClick={() => void toggle(c)}>
                      {c.isActive ? 'Switch off' : 'Switch on'}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

/** How many invite links were opened, how many people joined and were verified, and the top referrers. */
export function ReferralsSection({ token }: { token: string }) {
  const [summary, setSummary] = useState<ReferralSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    opsApi.referralSummary(token).then(setSummary, (err) => setError(describeOpsError(err)));
  }, [token]);

  return (
    <Section title="Referrals" testId="billing-referrals">
      {error ? (
        <p role="alert" className="text-sm text-red-300">
          {error}
        </p>
      ) : !summary ? (
        <p className="text-sm text-neutral-300">Loading...</p>
      ) : (
        <>
          <p className="text-sm" data-testid="referral-totals">
            Links opened: <strong>{summary.totals.visits}</strong> · Joined: <strong>{summary.totals.joined}</strong> · Verified:{' '}
            <strong>{summary.totals.approved}</strong>
          </p>
          {summary.topReferrers.length > 0 ? (
            <ul className="space-y-1 text-sm" data-testid="referral-top">
              {summary.topReferrers.map((t) => (
                <li key={t.userId}>
                  {t.name} {t.profileUid ? `(${t.profileUid})` : ''}: {t.joined} joined, {t.approved} verified
                </li>
              ))}
            </ul>
          ) : null}
        </>
      )}
    </Section>
  );
}

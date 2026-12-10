import { useCallback, useEffect, useState } from 'react';
import { opsApi } from '../api';
import { AdminPageShell, Section, labelClass, selectClass, when } from '../components/AdminPageShell';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Textarea } from '../components/ui/textarea';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table';
import { useAdminAction } from '../lib/useAdminAction';
import { AddPriceForm, SellerForm } from './BillingForms';
import { CouponsSection, ReferralsSection } from './CouponsSection';
import type { BillingConfig, MemberBilling, MemberMembership, MemberOrder, Plan, Price } from '../opsTypes';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REASON_MIN = 5;

/** Amounts are stored in paise; shown in rupees. */
export function rupees(amountMinor: number, currency = 'INR'): string {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(amountMinor / 100);
}

type MoneyAction =
  | { kind: 'billing'; enable: boolean }
  | { kind: 'grant' }
  | { kind: 'revoke'; membership: MemberMembership }
  | { kind: 'refund'; order: MemberOrder };

export function BillingPage({ token }: { token: string }) {
  const { busy, error, notice, run } = useAdminAction();
  const [config, setConfig] = useState<BillingConfig | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [prices, setPrices] = useState<Price[]>([]);
  const [userId, setUserId] = useState('');
  const [member, setMember] = useState<{ userId: string; data: MemberBilling } | null>(null);
  const [pending, setPending] = useState<MoneyAction | null>(null);
  const [reason, setReason] = useState('');
  const [grantPlan, setGrantPlan] = useState('');
  const [grantDays, setGrantDays] = useState('30');
  const [refundAmount, setRefundAmount] = useState('');

  const load = useCallback(async () => {
    const result = await run(() => Promise.all([opsApi.billingConfig(token), opsApi.plans(token)]));
    if (!result.ok) return;
    const [nextConfig, catalogue] = result.value;
    setConfig(nextConfig);
    setPlans(catalogue.plans);
    setPrices(catalogue.prices);
    setGrantPlan((current) => current || (catalogue.plans.find((plan) => plan.code !== 'free')?.code ?? ''));
  }, [run, token]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Re-reads the price table inside an action that is already running, so its notice stays. */
  const refreshCatalogue = useCallback(async () => {
    const catalogue = await opsApi.plans(token);
    setPlans(catalogue.plans);
    setPrices(catalogue.prices);
  }, [token]);

  async function toggleFree(key: string, free: boolean) {
    const result = await run(() => opsApi.setFreeInLaunchMode(token, key, free), `${key} is ${free ? 'free' : 'Prime only'} while billing is off.`);
    if (result.ok) setConfig(result.value);
  }

  async function togglePrice(price: Price) {
    const result = await run(() => opsApi.setPriceActive(token, price.id, !price.isActive), `Price ${price.isActive ? 'hidden from' : 'offered to'} members.`);
    if (result.ok) setPrices((current) => current.map((item) => (item.id === price.id ? { ...item, isActive: result.value.isActive } : item)));
  }

  async function lookUp(id = userId.trim()) {
    const result = await run(() => opsApi.member(token, id));
    if (result.ok) setMember({ userId: id, data: result.value });
  }

  function close() {
    setPending(null);
    setReason('');
    setRefundAmount('');
  }

  const refundMinor = refundAmount.trim() === '' ? undefined : Math.round(Number(refundAmount) * 100);
  const refundValid = refundMinor === undefined || (Number.isFinite(refundMinor) && refundMinor >= 1);
  const days = Number(grantDays);
  const grantValid = grantPlan !== '' && Number.isInteger(days) && days >= 1 && days <= 3650;
  const reasonValid = reason.trim().length >= REASON_MIN;

  async function confirm() {
    if (!pending) return;
    const why = reason.trim();
    let ok = false;
    if (pending.kind === 'billing') {
      const result = await run(
        () => opsApi.setBillingEnabled(token, pending.enable),
        pending.enable ? 'Billing is on. Prime features now need a membership.' : 'Billing is off. Every feature is free again.',
      );
      if (result.ok) setConfig(result.value);
      ok = result.ok;
    } else if (pending.kind === 'grant' && member) {
      ok = (await run(() => opsApi.grant(token, { userId: member.userId, planCode: grantPlan, days, reason: why }), `${grantPlan} given for ${days} days.`)).ok;
    } else if (pending.kind === 'revoke') {
      ok = (await run(() => opsApi.revokeGrant(token, pending.membership.id, why), 'Membership revoked.')).ok;
    } else if (pending.kind === 'refund') {
      ok = (await run(() => opsApi.refund(token, { orderId: pending.order.id, ...(refundMinor ? { amountMinor: refundMinor } : {}), reason: why }), 'Refund requested from the payment provider.')).ok;
    }
    close();
    if (ok && pending.kind !== 'billing' && member) {
      const fresh = await opsApi.member(token, member.userId).catch(() => null);
      if (fresh) setMember({ userId: member.userId, data: fresh });
    }
  }

  const needsReason = pending !== null && pending.kind !== 'billing';
  const canConfirm = !needsReason || (reasonValid && (pending?.kind !== 'refund' || refundValid) && (pending?.kind !== 'grant' || grantValid));

  return (
    <AdminPageShell
      title="Billing"
      intro="Whether members pay for Prime, which Prime features stay free until then, prices, and help for one member. Every change and every money action is recorded with your reason."
      error={error}
      notice={notice}
      testId="billing"
    >
      <Section title="Billing switch" testId="billing-switch">
        <p className="text-sm" data-testid="billing-state">
          {config === null ? 'Loading...' : config.billingEnabled ? 'On: Prime features need a membership.' : 'Off (launch mode): every feature is free.'}
        </p>
        <Button type="button" data-testid="billing-toggle" disabled={busy || config === null} onClick={() => config && setPending({ kind: 'billing', enable: !config.billingEnabled })}>
          {config?.billingEnabled ? 'Turn billing off' : 'Turn billing on'}
        </Button>
      </Section>

      <Section title="Free during launch" testId="billing-entitlements">
        <p className="text-sm text-neutral-300">While billing is off, the features marked Free are open to everyone.</p>
        <ul className="divide-y divide-neutral-800">
          {(config?.entitlements ?? []).map((item) => (
            <li key={item.key} className="flex flex-wrap items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="font-mono text-sm">{item.key}</p>
                {item.description ? <p className="text-xs text-neutral-300">{item.description}</p> : null}
              </div>
              <Button
                type="button"
                size="sm"
                variant={item.freeInLaunchMode ? 'default' : 'outline'}
                role="switch"
                aria-checked={item.freeInLaunchMode}
                aria-label={`${item.key} free during launch`}
                disabled={busy}
                onClick={() => void toggleFree(item.key, !item.freeInLaunchMode)}
              >
                {item.freeInLaunchMode ? 'Free' : 'Prime only'}
              </Button>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Plans and prices" testId="billing-prices">
        <Table scrollLabel="Plans and prices">
          <TableHeader>
            <TableRow>
              <TableHead>Plan</TableHead>
              <TableHead>Price</TableHead>
              <TableHead>Length</TableHead>
              <TableHead>Offered</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {prices.map((price) => (
              <TableRow key={price.id} data-testid="billing-price-row">
                <TableCell>{plans.find((plan) => plan.code === price.planCode)?.name.en ?? price.planCode}</TableCell>
                <TableCell>
                  {rupees(price.amountMinor, price.currency)} {price.taxIncluded ? 'incl.' : '+'} {price.taxRate}% GST
                </TableCell>
                <TableCell>{price.durationDays} days</TableCell>
                <TableCell>
                  <Button
                    type="button"
                    size="sm"
                    variant={price.isActive ? 'default' : 'outline'}
                    role="switch"
                    aria-checked={price.isActive}
                    aria-label={`${price.planCode} ${rupees(price.amountMinor, price.currency)} offered`}
                    disabled={busy}
                    onClick={() => void togglePrice(price)}
                  >
                    {price.isActive ? 'Offered' : 'Hidden'}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <p className="text-xs text-neutral-300">Plan names, features and limits are changed through the API for now (PATCH /admin/billing/plans/:code).</p>
      </Section>

      <AddPriceForm token={token} plans={plans} busy={busy} run={run} onCreated={refreshCatalogue} />
      <SellerForm token={token} busy={busy} run={run} />
      <CouponsSection token={token} plans={plans} busy={busy} run={run} />
      <ReferralsSection token={token} />

      <Section title="One member" testId="billing-member">
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (UUID.test(userId.trim())) void lookUp();
          }}
        >
          <label className={labelClass}>
            Member user ID
            <Input data-testid="billing-member-id" value={userId} maxLength={36} autoComplete="off" onChange={(event) => setUserId(event.target.value)} />
          </label>
          <Button type="submit" data-testid="billing-member-lookup" disabled={busy || !UUID.test(userId.trim())}>
            Look up
          </Button>
        </form>
        {member ? (
          <div className="space-y-4" data-testid="billing-member-result">
            <div className="space-y-2">
              <h3 className="font-semibold">Memberships</h3>
              {member.data.memberships.length === 0 ? <p className="text-sm text-neutral-300">None.</p> : null}
              <ul className="divide-y divide-neutral-800">
                {member.data.memberships.map((membership) => (
                  <li key={membership.id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm" data-testid="billing-membership">
                    <span>
                      {membership.planCode} · {membership.source} · {membership.status} · until {when(membership.endsAt)}
                    </span>
                    {membership.source === 'adminGrant' && membership.status === 'active' ? (
                      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setPending({ kind: 'revoke', membership })}>
                        Revoke
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
              <Button type="button" size="sm" data-testid="billing-grant" disabled={busy || plans.length === 0} onClick={() => setPending({ kind: 'grant' })}>
                Give a complimentary membership
              </Button>
            </div>
            <div className="space-y-2">
              <h3 className="font-semibold">Orders</h3>
              {member.data.orders.length === 0 ? <p className="text-sm text-neutral-300">None.</p> : null}
              <ul className="divide-y divide-neutral-800">
                {member.data.orders.map((order) => (
                  <li key={order.id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm" data-testid="billing-order">
                    <span>
                      {order.planCode} · {rupees(order.amountMinor, order.currency)} · {order.status} · {when(order.paidAt ?? order.createdAt)}
                      {order.refundedMinor > 0 ? ` · refunded ${rupees(order.refundedMinor, order.currency)}` : ''}
                    </span>
                    {order.status === 'paid' && order.refundedMinor < order.amountMinor ? (
                      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setPending({ kind: 'refund', order })}>
                        Refund
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        ) : null}
      </Section>

      {pending ? (
        <ConfirmDialog
          testId="billing-dialog"
          title={
            pending.kind === 'billing'
              ? pending.enable
                ? 'Turn billing on?'
                : 'Turn billing off?'
              : pending.kind === 'grant'
                ? 'Give a complimentary membership?'
                : pending.kind === 'revoke'
                  ? 'Revoke this membership?'
                  : 'Refund this order?'
          }
          confirmLabel="Confirm"
          busyLabel="Working..."
          busy={busy}
          confirmDisabled={!canConfirm}
          onConfirm={() => void confirm()}
          onClose={close}
        >
          {pending.kind === 'billing' ? (
            <p>{pending.enable ? 'Members without Prime lose the Prime features that are not marked Free. Check that prices and the payment provider are ready first.' : 'Every member gets every feature free until you turn billing on again.'}</p>
          ) : null}
          {pending.kind === 'grant' ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className={labelClass}>
                Plan
                <select data-testid="billing-grant-plan" className={`${selectClass} block w-full`} value={grantPlan} onChange={(event) => setGrantPlan(event.target.value)}>
                  {plans
                    .filter((plan) => plan.code !== 'free')
                    .map((plan) => (
                      <option key={plan.code} value={plan.code}>
                        {plan.name.en ?? plan.code}
                      </option>
                    ))}
                </select>
              </label>
              <label className={labelClass}>
                Days
                <Input data-testid="billing-grant-days" inputMode="numeric" value={grantDays} maxLength={4} onChange={(event) => setGrantDays(event.target.value)} />
              </label>
            </div>
          ) : null}
          {pending.kind === 'refund' ? (
            <label className={labelClass}>
              Amount in rupees (leave empty to refund what is left, {rupees(pending.order.amountMinor - pending.order.refundedMinor, pending.order.currency)})
              <Input data-testid="billing-refund-amount" inputMode="decimal" value={refundAmount} maxLength={10} onChange={(event) => setRefundAmount(event.target.value)} />
            </label>
          ) : null}
          {needsReason ? (
            <label className={labelClass}>
              Reason (kept in the audit log, at least {REASON_MIN} characters)
              <Textarea data-testid="billing-reason" value={reason} maxLength={500} rows={2} onChange={(event) => setReason(event.target.value)} />
            </label>
          ) : null}
        </ConfirmDialog>
      ) : null}
    </AdminPageShell>
  );
}

import { useCallback, useEffect, useState } from 'react';
import { orderPrices, track } from '../lib/analytics';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { api } from '../api';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ErrorNotice } from '../components/ErrorNotice';
import { Button } from '../components/ui/button';
import { describeError, type FriendlyError } from '../errors/messages';
import { formatDate, formatMoney, intervalLabel, openRazorpayCheckout, summarisePlan } from '../lib/billing';
import type { CouponQuote, InvoiceSummary, MyEntitlements, OrderTicket, PlanCatalogue } from '../types';

const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export function BillingPage({ token }: { token: string }) {
  const [me, setMe] = useState<MyEntitlements | null>(null);
  const [catalogue, setCatalogue] = useState<PlanCatalogue | null>(null);
  const [invoices, setInvoices] = useState<InvoiceSummary[]>([]);
  const [error, setError] = useState<FriendlyError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyPrice, setBusyPrice] = useState<string | null>(null);
  const [gstin, setGstin] = useState('');
  const [couponInput, setCouponInput] = useState('');
  /** Quotes for the applied coupon, per price id; a price the coupon does not cover has no entry. */
  const [coupon, setCoupon] = useState<{ code: string; quotes: Record<string, CouponQuote> } | null>(null);
  const [couponBusy, setCouponBusy] = useState(false);
  const [couponError, setCouponError] = useState<FriendlyError | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelError, setCancelError] = useState<FriendlyError | null>(null);

  const load = useCallback(async () => {
    try {
      const [entitlements, plans, list] = await Promise.all([api.getEntitlements(token), api.getPlans(token), api.listInvoices(token)]);
      setMe(entitlements);
      setCatalogue(plans);
      setInvoices(list.items);
      setError(null);
    } catch (err) {
      setError(describeError(err, 'billing'));
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  // A running paywall experiment may change the price order; the view and checkout starts are counted for it.
  const [paywallVariant, setPaywallVariant] = useState<string | undefined>(undefined);
  useEffect(() => {
    api.myExperiments(token).then(
      (result) => setPaywallVariant(result.assignments.paywall),
      () => undefined,
    );
    track(token, 'paywall_viewed');
  }, [token]);

  const gstinValue = gstin.trim().toUpperCase();
  const gstinInvalid = gstinValue !== '' && !GSTIN.test(gstinValue);

  async function buy(priceId: string) {
    if (busyPrice || gstinInvalid) return;
    track(token, 'checkout_started', paywallVariant ? { variant: paywallVariant } : undefined);
    setBusyPrice(priceId);
    setError(null);
    setNotice(null);
    try {
      const couponCode = coupon?.quotes[priceId] ? coupon.code : undefined;
      const order: OrderTicket = await api.createOrder(token, priceId, gstinValue || undefined, couponCode);
      let proof;
      if (order.provider === 'fake') {
        proof = await api.simulatePayment(token, order.orderId);
      } else {
        const result = await openRazorpayCheckout(order, {});
        if (result.kind === 'dismissed') return;
        if (result.kind === 'unavailable') {
          setError({ message: 'The payment window could not open. Please check your connection and try again.', fields: {}, reference: null });
          return;
        }
        proof = result.proof;
      }
      await api.verifyPayment(token, proof);
      setNotice('Payment received. Your plan is active and your invoice is ready.');
      await load();
    } catch (err) {
      setError(describeError(err, 'billing'));
    } finally {
      setBusyPrice(null);
    }
  }

  async function cancel() {
    setCancelBusy(true);
    setCancelError(null);
    try {
      const result = await api.cancelMembership(token);
      setConfirmCancel(false);
      setNotice(`We will not renew your plan. You keep your features until ${formatDate(result.endsAt)}.`);
      await load();
    } catch (err) {
      setCancelError(describeError(err, 'billing'));
    } finally {
      setCancelBusy(false);
    }
  }

  const summary = me ? summarisePlan(me) : null;
  const paidPlans = catalogue?.plans.filter((plan) => plan.prices.length > 0) ?? [];

  /** Asks the server what the coupon does to each price on sale; it is checked again when the order is made. */
  async function applyCoupon() {
    const code = couponInput.trim();
    if (!code || couponBusy) return;
    setCouponBusy(true);
    setCouponError(null);
    setCoupon(null);
    const priceIds = paidPlans.flatMap((plan) => plan.prices.map((price) => price.id));
    const results = await Promise.allSettled(priceIds.map((id) => api.checkCoupon(token, id, code)));
    const quotes: Record<string, CouponQuote> = {};
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') quotes[priceIds[index]] = result.value;
    });
    if (Object.keys(quotes).length > 0) {
      setCoupon({ code: Object.values(quotes)[0].code, quotes });
    } else {
      const firstError = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      setCouponError(describeError(firstError?.reason, 'billing'));
    }
    setCouponBusy(false);
  }

  return (
    <div className="min-h-screen bg-brand-canvas text-brand-charcoal">
      <main className="mx-auto max-w-2xl space-y-6 px-4 py-8 sm:px-6">
        <Link to="/app" className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-primary hover:underline">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back
        </Link>
        <h1 className="font-serif text-3xl font-bold">Your plan</h1>
        <div aria-live="polite" className="space-y-3">
          <ErrorNotice error={error} testId="billing-error" />
          {notice ? (
            <p role="status" data-testid="billing-notice" className="rounded-xl bg-green-50 px-3 py-2 text-sm text-green-800">
              {notice}
            </p>
          ) : null}
        </div>

        {summary ? (
          <section className="space-y-2 rounded-2xl border border-brand-border bg-white p-4" aria-labelledby="plan-heading">
            <h2 id="plan-heading" data-testid="billing-plan-title" className="text-lg font-semibold">
              {summary.title}
            </h2>
            {summary.detail ? (
              <p data-testid="billing-plan-detail" className="text-sm text-brand-muted">
                {summary.detail}
              </p>
            ) : null}
            {summary.canCancel ? (
              <Button variant="outline" size="sm" data-testid="billing-cancel" onClick={() => { setCancelError(null); setConfirmCancel(true); }}>
                Stop renewing
              </Button>
            ) : null}
          </section>
        ) : !error ? (
          <p role="status" className="text-sm text-brand-muted">Loading your plan...</p>
        ) : null}

        {catalogue && !catalogue.billingEnabled ? (
          <p data-testid="billing-launch-note" className="text-sm text-brand-muted">
            Paid plans are not on sale yet. All features are free while we launch.
          </p>
        ) : null}

        {catalogue?.billingEnabled && paidPlans.length > 0 ? (
          <section className="space-y-3" aria-labelledby="buy-heading">
            <h2 id="buy-heading" className="text-lg font-semibold">Choose a plan</h2>
            <div>
              <label htmlFor="gstin" className="block text-sm font-medium">GST number (optional)</label>
              <input
                id="gstin"
                data-testid="billing-gstin"
                value={gstin}
                onChange={(event) => setGstin(event.target.value)}
                maxLength={15}
                autoCapitalize="characters"
                aria-invalid={gstinInvalid}
                aria-describedby={gstinInvalid ? 'gstin-error' : undefined}
                className="mt-1 w-full rounded-xl border border-brand-border px-3 py-2 text-sm uppercase"
              />
              {gstinInvalid ? (
                <p id="gstin-error" role="alert" className="mt-1 text-sm text-red-700">
                  A GST number has 15 letters and digits, for example 24AABCU9603R1ZX.
                </p>
              ) : null}
            </div>
            <div>
              <label htmlFor="coupon" className="block text-sm font-medium">Coupon code (optional)</label>
              <div className="mt-1 flex gap-2">
                <input
                  id="coupon"
                  data-testid="billing-coupon"
                  value={couponInput}
                  onChange={(event) => {
                    setCouponInput(event.target.value);
                    setCoupon(null);
                    setCouponError(null);
                  }}
                  maxLength={30}
                  autoCapitalize="characters"
                  className="w-full min-w-0 rounded-xl border border-brand-border px-3 py-2 text-sm uppercase"
                />
                <Button type="button" variant="outline" size="sm" data-testid="billing-coupon-apply" disabled={couponBusy || couponInput.trim() === ''} onClick={() => void applyCoupon()}>
                  {couponBusy ? 'Checking...' : 'Apply'}
                </Button>
              </div>
              <ErrorNotice error={couponError} testId="billing-coupon-error" />
              {coupon ? (
                <p role="status" data-testid="billing-coupon-applied" className="mt-1 text-sm text-green-800">
                  Coupon {coupon.code} applied. The new prices are shown below.
                </p>
              ) : null}
            </div>
            {paidPlans.map((plan) => (
              <div key={plan.code} className="space-y-2 rounded-2xl border border-brand-border bg-white p-4">
                <h3 className="font-semibold">{plan.name.en ?? plan.code}</h3>
                <p className="text-sm text-brand-muted">{plan.description.en}</p>
                <ul className="space-y-2">
                  {orderPrices(plan.prices, paywallVariant).map((price) => (
                    <li key={price.id} className="flex items-center justify-between gap-3">
                      <span className="text-sm">
                        {intervalLabel(price.interval)}:{' '}
                        {coupon?.quotes[price.id] ? (
                          <span data-testid={`billing-coupon-price-${price.durationDays}`}>
                            <s className="text-brand-muted">{formatMoney(coupon.quotes[price.id].listMinor, price.currency)}</s>{' '}
                            <strong>{formatMoney(coupon.quotes[price.id].amountMinor, price.currency)}</strong> (incl. GST)
                          </span>
                        ) : (
                          <>
                            <strong>{formatMoney(price.amountMinor, price.currency)}</strong>
                            {price.taxIncluded ? ' (incl. GST)' : ' + GST'}
                          </>
                        )}
                      </span>
                      <Button
                        size="sm"
                        data-testid={`billing-buy-${price.durationDays}`}
                        disabled={busyPrice !== null}
                        aria-disabled={busyPrice !== null || gstinInvalid}
                        onClick={() => void buy(price.id)}
                      >
                        {busyPrice === price.id ? 'Processing...' : 'Buy'}
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </section>
        ) : null}

        <section className="space-y-2" aria-labelledby="invoices-heading">
          <h2 id="invoices-heading" className="text-lg font-semibold">Invoices</h2>
          {invoices.length === 0 ? (
            <p data-testid="billing-no-invoices" className="text-sm text-brand-muted">No invoices yet.</p>
          ) : (
            <ul className="space-y-2">
              {invoices.map((invoice) => (
                <li key={invoice.id}>
                  <Link
                    to={`/billing/invoices/${invoice.id}`}
                    data-testid="billing-invoice-row"
                    className="flex items-center justify-between gap-3 rounded-2xl border border-brand-border bg-white p-4 hover:bg-brand-primary-soft/30"
                  >
                    <span>
                      <span className="block font-semibold">{invoice.invoiceNumber}</span>
                      <span className="block text-sm text-brand-muted">
                        {invoice.planName}, {formatDate(invoice.issuedAt)}
                      </span>
                    </span>
                    <span className="text-sm font-semibold">
                      {formatMoney(invoice.amountMinor, invoice.currency)}
                      {invoice.refundedMinor > 0 ? <span className="block text-xs font-normal text-brand-muted">Refunded {formatMoney(invoice.refundedMinor, invoice.currency)}</span> : null}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>

      {confirmCancel ? (
        <ConfirmDialog
          title="Stop renewing your plan? You keep your features until the end date."
          confirmLabel="Stop renewing"
          busyLabel="Stopping..."
          busy={cancelBusy}
          error={cancelError}
          onConfirm={() => void cancel()}
          onClose={() => setConfirmCancel(false)}
        />
      ) : null}
    </div>
  );
}

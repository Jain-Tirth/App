import type { MyEntitlements, PlanPrice } from '../types';

/** 49900 INR -> "₹499.00" (other currencies keep their code). */
export function formatMoney(amountMinor: number, currency: string): string {
  const amount = (amountMinor / 100).toFixed(2);
  return currency === 'INR' ? `₹${amount}` : `${currency} ${amount}`;
}

const INTERVAL_LABEL: Record<PlanPrice['interval'], string> = {
  month: '1 month',
  quarter: '3 months',
  halfYear: '6 months',
  year: '1 year',
};

export function intervalLabel(interval: PlanPrice['interval']): string {
  return INTERVAL_LABEL[interval];
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function daysLeft(endsAtIso: string, now: Date = new Date()): number {
  return Math.max(0, Math.ceil((new Date(endsAtIso).getTime() - now.getTime()) / 86_400_000));
}

export interface PlanSummary {
  title: string;
  detail: string | null;
  /** Show "Stop renewing"? Only for a running paid plan that is not already cancelled. */
  canCancel: boolean;
}

/** One plain sentence about the member's plan. */
export function summarisePlan(me: MyEntitlements, now: Date = new Date()): PlanSummary {
  const name = me.plan.name.en ?? me.plan.code;
  const membership = me.membership;
  if (!membership) {
    return {
      title: `${name} plan`,
      detail: me.billingEnabled ? null : 'Everything is free while we launch.',
      canCancel: false,
    };
  }
  const left = daysLeft(membership.endsAt, now);
  const end = formatDate(membership.endsAt);
  if (membership.status === 'cancelled') {
    return { title: `${name} plan`, detail: `Not renewing. You keep your features until ${end} (${left} days left).`, canCancel: false };
  }
  if (membership.status === 'grace') {
    return { title: `${name} plan`, detail: `Your payment is overdue. Features stay on until ${end}.`, canCancel: true };
  }
  return { title: `${name} plan`, detail: `Active until ${end} (${left} days left).`, canCancel: true };
}

const RAZORPAY_SCRIPT = 'https://checkout.razorpay.com/v1/checkout.js';

interface RazorpayHandlerResponse {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}

interface RazorpayCtor {
  new (options: Record<string, unknown>): { open(): void; on(event: string, handler: () => void): void };
}

/** Loads Razorpay's checkout widget on demand (never part of the initial bundle). */
function loadRazorpay(): Promise<RazorpayCtor> {
  const existing = (window as unknown as { Razorpay?: RazorpayCtor }).Razorpay;
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = RAZORPAY_SCRIPT;
    script.async = true;
    script.onload = () => {
      const ctor = (window as unknown as { Razorpay?: RazorpayCtor }).Razorpay;
      if (ctor) resolve(ctor);
      else reject(new Error('widget missing'));
    };
    script.onerror = () => reject(new Error('widget blocked'));
    document.head.appendChild(script);
  });
}

export type CheckoutResult =
  | { kind: 'paid'; proof: { orderId: string; providerPaymentId: string; signature: string } }
  | { kind: 'dismissed' }
  | { kind: 'unavailable' };

/** Opens Razorpay's widget for an order and resolves with the signed proof, or that the member closed it. */
export async function openRazorpayCheckout(
  order: { orderId: string; providerOrderId: string; checkoutKey: string; amountMinor: number; currency: string },
  prefill: { name?: string; email?: string },
): Promise<CheckoutResult> {
  let Razorpay: RazorpayCtor;
  try {
    Razorpay = await loadRazorpay();
  } catch {
    return { kind: 'unavailable' };
  }
  return new Promise((resolve) => {
    const widget = new Razorpay({
      key: order.checkoutKey,
      order_id: order.providerOrderId,
      amount: order.amountMinor,
      currency: order.currency,
      name: 'Dhobi Matrimony',
      prefill,
      handler: (response: RazorpayHandlerResponse) =>
        resolve({
          kind: 'paid',
          proof: { orderId: order.orderId, providerPaymentId: response.razorpay_payment_id, signature: response.razorpay_signature },
        }),
      modal: { ondismiss: () => resolve({ kind: 'dismissed' }) },
    });
    widget.open();
  });
}

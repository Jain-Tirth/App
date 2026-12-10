import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { api } from '../api';
import { ErrorNotice } from '../components/ErrorNotice';
import { Button } from '../components/ui/button';
import { describeError, type FriendlyError } from '../errors/messages';
import { formatDate, formatMoney } from '../lib/billing';
import type { Invoice } from '../types';

/** A printable tax invoice (the browser's Print or Save as PDF). */
export function InvoicePage({ token }: { token: string }) {
  const { invoiceId = '' } = useParams();
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [error, setError] = useState<FriendlyError | null>(null);

  useEffect(() => {
    api
      .getInvoice(token, invoiceId)
      .then(setInvoice)
      .catch((err) => setError(describeError(err, 'billing')));
  }, [token, invoiceId]);

  return (
    <div className="min-h-screen bg-brand-canvas text-brand-charcoal print:bg-white">
      <main className="mx-auto max-w-2xl space-y-4 px-4 py-8 sm:px-6">
        <div className="flex items-center justify-between print:hidden">
          <Link to="/billing" className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-primary hover:underline">
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Back
          </Link>
          {invoice ? (
            <Button size="sm" variant="outline" data-testid="invoice-print" onClick={() => window.print()}>
              Print or save as PDF
            </Button>
          ) : null}
        </div>
        <ErrorNotice error={error} testId="invoice-error" />
        {invoice ? (
          <article className="space-y-4 rounded-2xl border border-brand-border bg-white p-5 print:border-0" data-testid="invoice">
            <header className="flex flex-wrap justify-between gap-2">
              <div>
                <h1 className="font-serif text-2xl font-bold">Tax invoice</h1>
                <p data-testid="invoice-number" className="text-sm text-brand-muted">{invoice.invoiceNumber}</p>
              </div>
              <p className="text-sm text-brand-muted">{formatDate(invoice.issuedAt)}</p>
            </header>
            <div className="grid gap-4 text-sm sm:grid-cols-2">
              <section aria-label="Seller">
                <h2 className="font-semibold">From</h2>
                <p>{invoice.seller.legalName || 'Dhobi Matrimony'}</p>
                {invoice.seller.address ? <p>{invoice.seller.address}</p> : null}
                {invoice.seller.gstin ? <p>GSTIN {invoice.seller.gstin}</p> : null}
              </section>
              <section aria-label="Buyer">
                <h2 className="font-semibold">Billed to</h2>
                <p>{invoice.buyerName}</p>
                <p>{invoice.buyerEmail}</p>
                {invoice.buyerGstin ? <p>GSTIN {invoice.buyerGstin}</p> : null}
              </section>
            </div>
            <table className="w-full text-sm">
              <caption className="sr-only">Invoice lines</caption>
              <thead>
                <tr className="border-b border-brand-border text-left">
                  <th scope="col" className="py-2 font-semibold">Item</th>
                  <th scope="col" className="py-2 text-right font-semibold">Amount</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="py-2">
                    {invoice.planName} plan
                    <span className="block text-xs text-brand-muted">
                      {formatDate(invoice.periodStart)} to {formatDate(invoice.periodEnd)}
                    </span>
                  </td>
                  <td className="py-2 text-right">{formatMoney(invoice.baseMinor, invoice.currency)}</td>
                </tr>
                <tr>
                  <td className="py-2">GST ({Number(invoice.taxRate)}%)</td>
                  <td data-testid="invoice-tax" className="py-2 text-right">{formatMoney(invoice.taxMinor, invoice.currency)}</td>
                </tr>
              </tbody>
              <tfoot>
                <tr className="border-t border-brand-border font-semibold">
                  <th scope="row" className="py-2 text-left">Total</th>
                  <td data-testid="invoice-total" className="py-2 text-right">{formatMoney(invoice.amountMinor, invoice.currency)}</td>
                </tr>
                {invoice.refundedMinor > 0 ? (
                  <tr>
                    <th scope="row" className="py-1 text-left font-normal text-brand-muted">Refunded</th>
                    <td className="py-1 text-right text-brand-muted">{formatMoney(invoice.refundedMinor, invoice.currency)}</td>
                  </tr>
                ) : null}
              </tfoot>
            </table>
          </article>
        ) : !error ? (
          <p role="status" className="text-sm text-brand-muted">Loading invoice...</p>
        ) : null}
      </main>
    </div>
  );
}

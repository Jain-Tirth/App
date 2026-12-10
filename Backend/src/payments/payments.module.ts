import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { env } from '../config/env';
import { FakePaymentProvider } from './fake-payment.provider';
import { NotificationsModule } from '../notifications/notifications.module';
import { BillingAdminService } from './billing-admin.service';
import { BillingAdminController, PaymentWebhooksController, PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { PAYMENT_PROVIDER, PAYMENTS_CLOCK, type PaymentProvider } from './payments.types';
import { RefundsService } from './refunds.service';
import { RazorpayProvider } from './razorpay.provider';
import { StorePurchasesService } from './store-purchases.service';

@Module({
  imports: [JwtModule.register({}), NotificationsModule],
  controllers: [PaymentsController, PaymentWebhooksController, BillingAdminController],
  providers: [
    PaymentsService,
    RefundsService,
    BillingAdminService,
    StorePurchasesService,
    { provide: PAYMENTS_CLOCK, useValue: () => new Date() },
    {
      provide: PAYMENT_PROVIDER,
      useFactory: (): PaymentProvider | null => {
        const payments = env.payments;
        if (payments.provider === 'razorpay') {
          return new RazorpayProvider({ keyId: payments.keyId, keySecret: payments.keySecret, webhookSecret: payments.webhookSecret });
        }
        if (payments.provider === 'fake') return new FakePaymentProvider();
        return null;
      },
    },
  ],
  exports: [PaymentsService],
})
export class PaymentsModule {}

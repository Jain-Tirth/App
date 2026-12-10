import { IsBoolean } from 'class-validator';

export class BillingSettingsDto {
  @IsBoolean()
  billingEnabled!: boolean;
}

export class EntitlementConfigDto {
  @IsBoolean()
  freeInLaunchMode!: boolean;
}

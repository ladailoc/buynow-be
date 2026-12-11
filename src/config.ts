import dotenv from 'dotenv';

dotenv.config();

export interface PaymentProviderConfig {
  providerName: string;
  bankCode: string;
  bankAccount: string;
  accountName: string;
  webhookSecret: string;
  expireMinutes: number;
  isConfigured: boolean;
}

export function getPaymentConfig(): PaymentProviderConfig {
  const providerName = (process.env.PAYMENT_PROVIDER_NAME || '').trim();
  const bankCode = (process.env.PAYMENT_BANK_CODE || '').trim();
  const bankAccount = (process.env.PAYMENT_BANK_ACCOUNT || '').trim();
  const accountName = (process.env.PAYMENT_ACCOUNT_NAME || '').trim();
  const webhookSecret = (process.env.PAYMENT_WEBHOOK_SECRET || '').trim();
  const expireMinutes = Math.max(1, Number(process.env.PAYMENT_EXPIRE_MINUTES || '15') || 15);

  const isConfigured = Boolean(bankCode && bankAccount && accountName && webhookSecret);
  return {
    providerName: providerName || (isConfigured ? 'BANK_TRANSFER' : 'UNCONFIGURED'),
    bankCode,
    bankAccount,
    accountName,
    webhookSecret,
    expireMinutes,
    isConfigured,
  };
}

export const appConfig = {
  port: Number(process.env.PORT || '4000') || 4000,
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:3000',
  databasePath: process.env.DATABASE_PATH || './data/buynow.sqlite',
};

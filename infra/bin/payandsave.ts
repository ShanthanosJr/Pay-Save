#!/usr/bin/env node
import { App } from 'aws-cdk-lib';
import {
  PayAndSaveDrVaultStack,
  PayAndSaveRegistryStack,
  PayAndSaveStack,
} from '../lib/payandsave-stack';

/**
 * Stacks:
 *   PayAndSave-Registry          shared ECR repository (deploy first)
 *   PayAndSave-DrVault-production backup vault in the second region
 *   PayAndSave-staging / -production
 *
 * Context (cdk.json or -c): region, backupRegion, certificateArn,
 * alarmEmail, imageTag, stagingDomain, productionDomain, and per-stage
 * non-secret settings under "<stage>Env" (see infra/README).
 * Optional staff console: <stage>ConsoleDomain plus consoleCertificateArn
 * (or <stage>ConsoleCertificateArn), a us-east-1 certificate.
 */
const app = new App();
const ctx = (k: string, fallback?: string): string => {
  const v = app.node.tryGetContext(k) as string | undefined;
  if (v === undefined || v === '') {
    if (fallback !== undefined) return fallback;
    throw new Error(`missing context: -c ${k}=...`);
  }
  return v;
};

const account = process.env.CDK_DEFAULT_ACCOUNT;
const region = ctx('region', 'ap-south-1');
const backupRegion = ctx('backupRegion', 'ap-southeast-1');

const registry = new PayAndSaveRegistryStack(app, 'PayAndSave-Registry', { env: { account, region } });
new PayAndSaveDrVaultStack(app, 'PayAndSave-DrVault-production', {
  env: { account, region: backupRegion },
  stage: 'production',
});

const defaults = (): Record<string, string> => ({
  SMS_PROVIDER: 'notifylk',
  SMS_SENDER_ID: 'PayAndSave',
  EMAIL_PROVIDER: 'smtp',
  SMTP_HOST: 'email-smtp.ap-south-1.amazonaws.com',
  SMTP_PORT: '587',
  PUSH_PROVIDER: 'fcm',
  // identity checks stay off until a KYC vendor is signed (plan decision #3)
  KYC_PROVIDER: 'disabled',
  // Pay&Save's own fees (ADR-0005): set BILLING_PROVIDER=payhere, PAYHERE_MODE
  // and PAYHERE_MERCHANT_ID in "<stage>Env" once the merchant is approved
  BILLING_PROVIDER: 'disabled',
});

const optional = (k: string): string | undefined => {
  const v = app.node.tryGetContext(k) as string | undefined;
  return v === undefined || v === '' ? undefined : v;
};

for (const stage of ['staging', 'production'] as const) {
  const consoleDomain = optional(`${stage}ConsoleDomain`);
  // from cdk.json it is an object; from `-c stagingEnv='{"…":"…"}'` it is a JSON string
  const raw = app.node.tryGetContext(`${stage}Env`) as Record<string, string> | string | undefined;
  const overrides: Record<string, string> = typeof raw === 'string' ? JSON.parse(raw) : (raw ?? {});
  new PayAndSaveStack(app, `PayAndSave-${stage}`, {
    env: { account, region },
    repository: registry.repository,
    settings: {
      stage,
      domainName: ctx(`${stage}Domain`),
      certificateArn: ctx(`${stage}CertificateArn`, ctx('certificateArn')),
      alarmEmail: ctx('alarmEmail'),
      imageTag: ctx('imageTag', 'latest'),
      backupRegion,
      // EMAIL_FROM and CORS_ORIGINS have no safe default: give them per stage
      appEnvironment: { ...defaults(), ...overrides },
      console: consoleDomain
        ? {
            domainName: consoleDomain,
            certificateArn: optional(`${stage}ConsoleCertificateArn`) ?? ctx('consoleCertificateArn'),
          }
        : undefined,
    },
  });
}

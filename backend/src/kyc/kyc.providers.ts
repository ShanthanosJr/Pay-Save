import { randomUUID } from 'node:crypto';
import { AppException } from '../common/errors/app.exception';
import type { KycConfig } from '../config/app-config';
import {
  KycExpected,
  KycImages,
  KycProvider,
  KycReading,
} from './kyc-provider';

/**
 * Development and tests only (refused in production by the config). Reads
 * back the person's own record, so any three photos pass.
 */
export class FakeKycProvider implements KycProvider {
  readonly name = 'fake';
  readonly available = true;

  read(_images: KycImages, expected: KycExpected): Promise<KycReading> {
    return Promise.resolve({
      providerRef: `fake-${randomUUID()}`,
      nic: expected.nic,
      fullName: expected.fullName,
      livenessPassed: true,
      faceMatchBp: 9600,
    });
  }
}

/** No vendor signed yet. */
export class DisabledKycProvider implements KycProvider {
  readonly name = 'disabled';
  readonly available = false;

  read(): Promise<KycReading> {
    return Promise.reject(kycUnavailable());
  }
}

export const kycUnavailable = () =>
  new AppException(
    503,
    'KYC_UNAVAILABLE',
    'Identity verification is not available yet',
  );

export function kycProviderFor(cfg: KycConfig): KycProvider {
  switch (cfg.provider) {
    case 'fake':
      return new FakeKycProvider();
    case 'disabled':
      return new DisabledKycProvider();
  }
}

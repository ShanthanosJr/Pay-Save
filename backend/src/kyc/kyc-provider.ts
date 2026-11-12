export const KYC_PROVIDER = Symbol('KYC_PROVIDER');

export interface KycImages {
  nicFront: Buffer;
  nicBack: Buffer;
  selfie: Buffer;
}

/** What the person is expected to be, from their own account. */
export interface KycExpected {
  nic: string;
  fullName: string;
  birthDate: string | null;
}

/** What the vendor read and measured. Null = could not tell. */
export interface KycReading {
  providerRef: string | null;
  nic: string | null;
  fullName: string | null;
  livenessPassed: boolean | null;
  /** Selfie ↔ NIC photo similarity in basis points (9000 = 90%). */
  faceMatchBp: number | null;
}

/**
 * One identity-verification vendor (document OCR + liveness + face match).
 * Images are passed through and never stored by Pay&Save.
 */
export interface KycProvider {
  readonly name: string;
  /** False when no vendor is configured; tier-gated actions stay closed. */
  readonly available: boolean;
  read(images: KycImages, expected: KycExpected): Promise<KycReading>;
}

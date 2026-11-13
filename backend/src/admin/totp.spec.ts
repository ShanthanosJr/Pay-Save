import { base32Decode, base32Encode, matchTotp, totpAt } from './totp';

// RFC 6238 appendix B test secret "12345678901234567890" (SHA-1)
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));

describe('totp', () => {
  it('round-trips base32', () => {
    const b = Buffer.from([0, 1, 2, 250, 255, 7, 9]);
    expect(base32Decode(base32Encode(b))).toEqual(b);
    expect(RFC_SECRET).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  });

  it('matches the RFC 6238 vectors (last 6 digits)', () => {
    expect(totpAt(RFC_SECRET, Math.floor(59 / 30))).toBe('287082');
    expect(totpAt(RFC_SECRET, Math.floor(1111111109 / 30))).toBe('081804');
    expect(totpAt(RFC_SECRET, Math.floor(1234567890 / 30))).toBe('005924');
    expect(totpAt(RFC_SECRET, Math.floor(2000000000 / 30))).toBe('279037');
  });

  it('accepts one step of drift either way, nothing more', () => {
    const at = new Date(1_234_567_890_000);
    const step = Math.floor(1234567890 / 30);
    expect(matchTotp(RFC_SECRET, totpAt(RFC_SECRET, step), at)).toBe(step);
    expect(matchTotp(RFC_SECRET, totpAt(RFC_SECRET, step - 1), at)).toBe(
      step - 1,
    );
    expect(matchTotp(RFC_SECRET, totpAt(RFC_SECRET, step + 1), at)).toBe(
      step + 1,
    );
    expect(matchTotp(RFC_SECRET, totpAt(RFC_SECRET, step - 2), at)).toBeNull();
    expect(matchTotp(RFC_SECRET, '12345', at)).toBeNull();
  });
});

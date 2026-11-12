import { decideKyc, namesMatch } from './kyc-decision';
import type { KycReading } from './kyc-provider';

const expected = {
  nic: '199012300123',
  fullName: 'Amaya Perera',
  birthDate: '1990-05-02',
};
const good: KycReading = {
  providerRef: 'r1',
  nic: '1990 1230 0123',
  fullName: 'Herath Mudiyanselage Amaya Kumari Perera',
  livenessPassed: true,
  faceMatchBp: 9400,
};

describe('namesMatch', () => {
  it('accepts a short name inside the full NIC name', () => {
    expect(namesMatch('Amaya Perera', good.fullName!)).toBe(true);
  });
  it('accepts Sinhala and Tamil script', () => {
    expect(namesMatch('අමායා පෙරේරා', 'හේරත් අමායා පෙරේරා')).toBe(true);
    expect(namesMatch('கவின் ராஜ்', 'செல்வராஜா கவின் ராஜ்')).toBe(true);
  });
  it('rejects a different person', () => {
    expect(namesMatch('Nimal Silva', good.fullName!)).toBe(false);
    expect(namesMatch('', good.fullName!)).toBe(false);
  });
});

describe('decideKyc', () => {
  it('approves a clean match', () => {
    expect(decideKyc(expected, good)).toEqual({
      status: 'approved',
      reasons: [],
      nicMatches: true,
      nameMatches: true,
    });
  });

  it('rejects someone else’s NIC', () => {
    const d = decideKyc(expected, { ...good, nic: '199112300123' });
    expect(d.status).toBe('rejected');
    expect(d.reasons).toContain('nic_mismatch');
  });

  it('rejects a failed liveness check or a clearly different face', () => {
    expect(decideKyc(expected, { ...good, livenessPassed: false }).status).toBe(
      'rejected',
    );
    expect(decideKyc(expected, { ...good, faceMatchBp: 4000 }).status).toBe(
      'rejected',
    );
  });

  it('sends uncertain results to review', () => {
    for (const r of [
      { ...good, nic: null },
      { ...good, fullName: 'Nimal Silva' },
      { ...good, faceMatchBp: 7000 },
      { ...good, livenessPassed: null },
    ]) {
      expect(decideKyc(expected, r).status).toBe('needs_review');
    }
  });
});

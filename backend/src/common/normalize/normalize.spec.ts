import { AppException } from '../errors/app.exception';
import { normalizeEmail } from './email';
import { maskNic, normalizeNic } from './nic';
import { maskPhone, normalizePhone, tryNormalizePhone } from './phone';

describe('normalizePhone', () => {
  it.each([
    '0771234567',
    '94771234567',
    '+94771234567',
    '077 123 4567',
    '+94-77-1234567',
    '(077)1234567',
  ])('accepts %s', (input) => {
    expect(normalizePhone(input)).toBe('+94771234567');
  });

  it.each([
    '',
    '0112345678',
    '077123456',
    '07712345678',
    '+9477123456x',
    '+14155550100',
    '771234567',
    'abc',
  ])('rejects %p with 400', (input) => {
    expect(() => normalizePhone(input)).toThrow(AppException);
    try {
      normalizePhone(input);
    } catch (e) {
      expect((e as AppException).getStatus()).toBe(400);
    }
  });

  it('tryNormalizePhone returns null instead of throwing', () => {
    expect(tryNormalizePhone('nope')).toBeNull();
    expect(tryNormalizePhone('0771234567')).toBe('+94771234567');
  });

  it('masks the middle', () => {
    expect(maskPhone('+94771234521')).toBe('+9477*****21');
  });
});

describe('normalizeNic', () => {
  it('accepts old format case-insensitively and upper-cases', () => {
    expect(normalizeNic('853202345v')).toBe('853202345V');
    expect(normalizeNic(' 853202345X ')).toBe('853202345X');
  });

  it('accepts new 12 digit format', () => {
    expect(normalizeNic('198532002345')).toBe('198532002345');
  });

  it.each([
    '85320234V',
    '8532023456',
    '853202345Z',
    '19853200234',
    '1985320023456',
    '850002345V',
    '853672345V',
    '',
    'abc',
  ])('rejects %p', (input) => {
    expect(() => normalizeNic(input)).toThrow(AppException);
  });

  it('masks all but the last 3 chars', () => {
    expect(maskNic('853202345V')).toBe('*******45V');
  });
});

describe('normalizeEmail', () => {
  it('trims and lower-cases', () => {
    expect(normalizeEmail('  Foo@Example.COM ')).toBe('foo@example.com');
  });
});

describe('NIC date of birth', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nic = require('./nic') as typeof import('./nic');

  it('reads both formats and the +500 offset for women', () => {
    expect(nic.nicBirthDate('901230012V')).toBe('1990-05-02');
    expect(nic.nicBirthDate('199012300123')).toBe('1990-05-02');
    expect(nic.nicBirthDate('906230012V')).toBe('1990-05-02');
    expect(nic.nicBirthDate('200000101234')).toBe('2000-01-01');
  });

  it('counts every year as a leap year', () => {
    expect(nic.nicBirthDate('200006001234')).toBe('2000-02-29');
    expect(nic.nicBirthDate('199006001234')).toBe('1990-03-01');
    expect(nic.nicBirthDate('199006101234')).toBe('1990-03-01');
    expect(nic.nicBirthDate('199036601234')).toBe('1990-12-31');
  });

  it('computes age on a date', () => {
    expect(nic.ageOn('1990-05-02', '2026-05-01')).toBe(35);
    expect(nic.ageOn('1990-05-02', '2026-05-02')).toBe(36);
  });

  it('rejects an age that disagrees with the NIC, and minors', () => {
    expect(nic.assertAgeMatchesNic('901230012V', 36, '2026-11-11')).toBe(
      '1990-05-02',
    );
    expect(nic.assertAgeMatchesNic('901230012V', 35, '2026-11-11')).toBe(
      '1990-05-02',
    );
    expect(() =>
      nic.assertAgeMatchesNic('901230012V', 30, '2026-11-11'),
    ).toThrow('Age does not match');
    expect(() =>
      nic.assertAgeMatchesNic('201012300123', 18, '2026-11-11'),
    ).toThrow('18 or older');
  });
});

import { cleanProps, isKnownEvent } from './analytics';
import { compareVersions } from './semver';

describe('compareVersions', () => {
  it('orders numerically, ignoring build metadata', () => {
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('1.0.9', '1.0.10')).toBe(-1);
    expect(compareVersions('2.0', '1.9.9')).toBe(1);
    expect(compareVersions('1.2.0+45', '1.2.0')).toBe(0);
  });
});

describe('analytics hygiene', () => {
  it('stores only known events', () => {
    expect(isKnownEvent('circle_created')).toBe(true);
    expect(isKnownEvent('user_phone_0771234567')).toBe(false);
  });

  it('keeps short primitives and drops anything personal', () => {
    expect(
      cleanProps({
        screen: 'circle',
        step: 2,
        ok: true,
        phone: '077 123 4567',
        nic: '901230012V',
        email: 'a@b.lk',
        nested: { x: 1 },
        'Bad-Key': 'x',
        long: 'x'.repeat(61),
      }),
    ).toEqual({ screen: 'circle', step: 2, ok: true });
    expect(cleanProps(['a'])).toEqual({});
  });
});

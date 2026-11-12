import { AppException } from '../errors/app.exception';

function validDayCode(day: number): boolean {
  return (day >= 1 && day <= 366) || (day >= 501 && day <= 866);
}

export function normalizeNic(input: string): string {
  const nic = input.trim().toUpperCase();
  let ok = false;
  if (/^\d{9}[VX]$/.test(nic)) ok = validDayCode(Number(nic.slice(2, 5)));
  else if (/^\d{12}$/.test(nic))
    ok =
      Number(nic.slice(0, 4)) >= 1900 && validDayCode(Number(nic.slice(4, 7)));
  if (!ok) throw new AppException(400, 'INVALID_NIC', 'Invalid NIC number');
  return nic;
}

export function maskNic(nic: string): string {
  return `${'*'.repeat(Math.max(0, nic.length - 3))}${nic.slice(-3)}`;
}

/**
 * Date of birth encoded in a normalised NIC, as YYYY-MM-DD. Both formats
 * count days as if every year were a leap year, and add 500 for women.
 */
export function nicBirthDate(nic: string): string | null {
  let year: number;
  let day: number;
  if (/^\d{9}[VX]$/.test(nic)) {
    year = 1900 + Number(nic.slice(0, 2));
    day = Number(nic.slice(2, 5));
  } else if (/^\d{12}$/.test(nic)) {
    year = Number(nic.slice(0, 4));
    day = Number(nic.slice(4, 7));
  } else return null;
  if (day > 500) day -= 500;
  if (day < 1 || day > 366) return null;
  // walk a leap-year calendar (2000), then fix 29 Feb in ordinary years
  const d = new Date(Date.UTC(2000, 0, day));
  let month = d.getUTCMonth() + 1;
  let date = d.getUTCDate();
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  if (month === 2 && date === 29 && !leap) {
    month = 3;
    date = 1;
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${year}-${pad(month)}-${pad(date)}`;
}

/** Whole years between a YYYY-MM-DD birth date and `today` (YYYY-MM-DD). */
export function ageOn(birthDate: string, today: string): number {
  const [by, bm, bd] = birthDate.split('-').map(Number);
  const [ty, tm, td] = today.split('-').map(Number);
  return ty - by - (tm < bm || (tm === bm && td < bd) ? 1 : 0);
}

/**
 * The typed age must agree with the NIC. One year of slack covers a
 * birthday on the day of sign-up in another time zone.
 */
export function assertAgeMatchesNic(
  nic: string,
  age: number,
  today: string,
): string {
  const birthDate = nicBirthDate(nic);
  if (!birthDate)
    throw new AppException(400, 'INVALID_NIC', 'Invalid NIC number');
  const derived = ageOn(birthDate, today);
  if (derived < 18)
    throw new AppException(400, 'NIC_UNDER_AGE', 'You must be 18 or older');
  if (Math.abs(derived - age) > 1)
    throw new AppException(
      400,
      'NIC_AGE_MISMATCH',
      'Age does not match the date of birth in the NIC',
      { ageFromNic: derived },
    );
  return birthDate;
}

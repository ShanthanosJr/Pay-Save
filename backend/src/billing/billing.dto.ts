import { IsIn, Matches } from 'class-validator';

export class CheckoutDto {
  @Matches(/^[a-z][a-z0-9_]{1,29}$/)
  planCode!: string;

  @IsIn(['month', 'year'])
  period!: 'month' | 'year';
}

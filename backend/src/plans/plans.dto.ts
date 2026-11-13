import { IsString, MaxLength, MinLength } from 'class-validator';

export class RedeemPromoDto {
  @IsString()
  @MinLength(4)
  @MaxLength(30)
  code!: string;
}

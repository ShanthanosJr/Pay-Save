import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class StaffLoginDto {
  @IsEmail()
  email!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  password!: string;

  @Matches(/^\d{6}$/)
  code!: string;
}

/** Every change a staff member makes says why; the reason goes to the audit log. */
export class ReasonDto {
  @Transform(trim)
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}

export class SearchUsersDto {
  @Transform(trim)
  @IsString()
  @MinLength(3)
  @MaxLength(100)
  q!: string;
}

export class KycDecisionDto {
  @IsIn(['approved', 'rejected'])
  decision!: 'approved' | 'rejected';

  @Transform(trim)
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  note!: string;
}

export class ReportsQueryDto {
  @IsOptional()
  @IsIn(['open', 'actioned', 'dismissed'])
  status?: 'open' | 'actioned' | 'dismissed';
}

export class ResolveReportDto {
  @IsIn(['actioned', 'dismissed'])
  status!: 'actioned' | 'dismissed';

  @Transform(trim)
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  resolution!: string;
}

export class RiskQueryDto {
  @IsOptional()
  @IsIn(['open', 'actioned', 'dismissed'])
  status?: 'open' | 'actioned' | 'dismissed';
}

export class ResolveRiskDto extends ResolveReportDto {}

export class GrantPlanDto extends ReasonDto {
  @Matches(/^[a-z][a-z0-9_]{1,29}$/)
  planCode!: string;

  @IsInt()
  @Min(1)
  @Max(730)
  days!: number;
}

export class CreatePromoDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @Matches(/^[A-Z0-9]{4,20}$/)
  code!: string;

  @Matches(/^[a-z][a-z0-9_]{1,29}$/)
  planCode!: string;

  @IsInt()
  @Min(1)
  @Max(730)
  days!: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  maxRedemptions?: number;

  @IsOptional()
  @IsISO8601()
  expiresAt?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class AuditQueryDto {
  @IsIn([
    'user',
    'circle',
    'kyc_check',
    'report',
    'promo',
    'grant',
    'staff',
    'risk_signal',
  ])
  targetType!:
    | 'user'
    | 'circle'
    | 'kyc_check'
    | 'report'
    | 'promo'
    | 'grant'
    | 'staff'
    | 'risk_signal';

  @IsString()
  @MaxLength(64)
  targetId!: string;
}

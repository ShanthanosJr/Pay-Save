import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  AuditQueryDto,
  CreatePromoDto,
  GrantPlanDto,
  KycDecisionDto,
  ReasonDto,
  ReportsQueryDto,
  ResolveReportDto,
  ResolveRiskDto,
  RiskQueryDto,
  SearchUsersDto,
  StaffLoginDto,
} from './admin.dto';
import { AdminService } from './admin.service';
import { RiskService } from './risk.service';
import { CurrentStaff, StaffAuthService, StaffRole } from './staff-auth';
import type { StaffContext } from './staff-auth';

/**
 * Back-office API for the staff console. Not for the app: staff tokens come
 * only from /admin/auth/login and are refused everywhere else.
 */
@Controller('admin')
export class AdminController {
  constructor(
    private readonly auth: StaffAuthService,
    private readonly admin: AdminService,
    private readonly risk: RiskService,
  ) {}

  @Post('auth/login')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 900_000 } })
  login(@Body() dto: StaffLoginDto) {
    return this.auth.login(dto.email, dto.password, dto.code);
  }

  @Get('me')
  @StaffRole('support')
  me(@CurrentStaff() ctx: StaffContext) {
    return ctx.staff;
  }

  // ---------- people ----------

  @Get('users')
  @StaffRole('support')
  search(@CurrentStaff() ctx: StaffContext, @Query() q: SearchUsersDto) {
    return this.admin.searchUsers(ctx, q.q);
  }

  @Get('users/:id')
  @StaffRole('support')
  user(
    @CurrentStaff() ctx: StaffContext,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.admin.getUser(ctx, id);
  }

  @Post('users/:id/suspend')
  @HttpCode(204)
  @StaffRole('admin')
  async suspend(
    @CurrentStaff() ctx: StaffContext,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReasonDto,
  ): Promise<void> {
    await this.admin.suspend(ctx, id, dto.reason);
  }

  @Post('users/:id/unsuspend')
  @HttpCode(204)
  @StaffRole('admin')
  async unsuspend(
    @CurrentStaff() ctx: StaffContext,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReasonDto,
  ): Promise<void> {
    await this.admin.unsuspend(ctx, id, dto.reason);
  }

  @Post('users/:id/plan-grants')
  @StaffRole('admin')
  grant(
    @CurrentStaff() ctx: StaffContext,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: GrantPlanDto,
  ) {
    return this.admin.grantPlan(ctx, id, dto.planCode, dto.days, dto.reason);
  }

  @Post('plan-grants/:id/end')
  @HttpCode(204)
  @StaffRole('admin')
  async endGrant(
    @CurrentStaff() ctx: StaffContext,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReasonDto,
  ): Promise<void> {
    await this.admin.endGrant(ctx, id, dto.reason);
  }

  // ---------- identity checks ----------

  @Get('kyc-checks')
  @StaffRole('reviewer')
  kycQueue(@CurrentStaff() ctx: StaffContext) {
    return this.admin.kycQueue(ctx);
  }

  @Post('kyc-checks/:id/decision')
  @HttpCode(204)
  @StaffRole('reviewer')
  async decideKyc(
    @CurrentStaff() ctx: StaffContext,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: KycDecisionDto,
  ): Promise<void> {
    await this.admin.decideKyc(ctx, id, dto.decision, dto.note);
  }

  // ---------- reports ----------

  @Get('reports')
  @StaffRole('reviewer')
  reports(@CurrentStaff() ctx: StaffContext, @Query() q: ReportsQueryDto) {
    return this.admin.reportsQueue(ctx, q.status ?? 'open');
  }

  @Post('reports/:id/resolve')
  @HttpCode(204)
  @StaffRole('reviewer')
  async resolve(
    @CurrentStaff() ctx: StaffContext,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ResolveReportDto,
  ): Promise<void> {
    await this.admin.resolveReport(ctx, id, dto.status, dto.resolution);
  }

  // ---------- risk signals ----------

  @Get('risk-signals')
  @StaffRole('reviewer')
  riskQueue(@CurrentStaff() ctx: StaffContext, @Query() q: RiskQueryDto) {
    return this.admin.riskQueue(ctx, q.status ?? 'open');
  }

  @Post('risk-signals/:id/resolve')
  @HttpCode(204)
  @StaffRole('reviewer')
  async resolveRisk(
    @CurrentStaff() ctx: StaffContext,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ResolveRiskDto,
  ): Promise<void> {
    await this.admin.resolveRisk(ctx, id, dto.status, dto.resolution);
  }

  /** Runs every rule now instead of waiting for the 15-minute scan. */
  @Post('risk-signals/scan')
  @HttpCode(200)
  @StaffRole('admin')
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  async scanRisk(@CurrentStaff() ctx: StaffContext) {
    const raised = await this.risk.scan();
    await this.admin.logRiskScan(ctx, raised);
    return { raised };
  }

  // ---------- promo codes ----------

  @Get('promo-codes')
  @StaffRole('admin')
  promos() {
    return this.admin.listPromos();
  }

  @Post('promo-codes')
  @StaffRole('admin')
  createPromo(@CurrentStaff() ctx: StaffContext, @Body() dto: CreatePromoDto) {
    return this.admin.createPromo(ctx, dto);
  }

  // ---------- audit ----------

  @Get('audit')
  @StaffRole('admin')
  audit(@CurrentStaff() ctx: StaffContext, @Query() q: AuditQueryDto) {
    return this.admin.audit(ctx, q.targetType, q.targetId);
  }
}

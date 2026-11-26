import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { SharePayoutMethodsDto } from '../payouts/dto/payouts.dto';
import { CircleInvitationsService } from './circle-invitations.service';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import type { AuthUser } from '../auth/jwt-auth.guard';
import { CircleRole, CurrentMembership } from './circle-role.guard';
import type { Membership } from './circle-role.guard';
import { CirclesService } from './circles.service';
import { TurnSwapsService } from './turn-swaps.service';
import { DefaultsService } from './defaults.service';
import { RejectContributionDto } from '../contributions/dto/contributions.dto';
import type { Response } from 'express';
import {
  AcceptInvitationDto,
  CircleSettingsDto,
  CloseCycleDto,
  InvitePalsDto,
  CreateCircleDto,
  JoinCircleDto,
  LedgerQueryDto,
  RemoveMemberDto,
  RequestSwapDto,
  SetSlotsDto,
  SwapAnswerDto,
  MarkDefaultDto,
  ShareSlotDto,
  SignAgreementDto,
  StartCircleDto,
} from './dto/circles.dto';

@Controller('circles')
@UseGuards(JwtAuthGuard)
export class CirclesController {
  constructor(
    private readonly circles: CirclesService,
    private readonly invitations: CircleInvitationsService,
    private readonly swaps: TurnSwapsService,
    private readonly defaults: DefaultsService,
  ) {}

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateCircleDto) {
    return this.circles.create(user.id, dto);
  }

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.circles.list(user.id);
  }

  @Post('join')
  @HttpCode(200)
  join(@CurrentUser() user: AuthUser, @Body() dto: JoinCircleDto) {
    return this.circles.join(user.id, dto.code);
  }

  @Get(':id')
  @CircleRole('member')
  get(@CurrentMembership() m: Membership) {
    return this.circles.get(m);
  }

  @Patch(':id')
  @CircleRole('organizer')
  settings(@CurrentMembership() m: Membership, @Body() dto: CircleSettingsDto) {
    return this.circles.updateSettings(
      m,
      dto.collectionMode,
      dto.firstDueDate,
      {
        graceDays: dto.graceDays,
        lateFeeMinor: dto.lateFeeMinor,
      },
    );
  }

  /** Which of my payment methods this circle may see. */
  @Put(':id/payout-methods')
  @CircleRole('member')
  sharePayout(
    @CurrentMembership() m: Membership,
    @Body() dto: SharePayoutMethodsDto,
  ) {
    return this.circles.sharePayout(m, dto.methodIds, dto.preferredId);
  }

  /** Who I pay this cycle, with their payment details (logged). */
  @Get(':id/pay-to')
  @CircleRole('member')
  payTo(@CurrentMembership() m: Membership) {
    return this.circles.payTo(m);
  }

  @Get(':id/invitable-pals')
  @CircleRole('organizer')
  invitable(@CurrentMembership() m: Membership) {
    return this.invitations.invitable(m);
  }

  @Post(':id/invitations')
  @CircleRole('organizer')
  invite(@CurrentMembership() m: Membership, @Body() dto: InvitePalsDto) {
    return this.invitations.invite(m, dto.userIds, dto.message);
  }

  @Delete(':id/invitations/:invitationId')
  @CircleRole('organizer')
  cancelInvitation(
    @CurrentMembership() m: Membership,
    @Param('invitationId', new ParseUUIDPipe()) invitationId: string,
  ) {
    return this.invitations.cancel(m, invitationId);
  }

  @Post(':id/lottery/commit')
  @HttpCode(200)
  @CircleRole('organizer')
  commitLottery(@CurrentMembership() m: Membership) {
    return this.circles.commitLottery(m);
  }

  /** Sign the circle agreement shown in `detail.agreement`. */
  @Post(':id/agreement')
  @HttpCode(200)
  @CircleRole('member')
  signAgreement(
    @CurrentMembership() m: Membership,
    @Body() dto: SignAgreementDto,
  ) {
    return this.circles.signAgreement(m, dto.termsHash);
  }

  @Post(':id/start')
  @HttpCode(200)
  @CircleRole('organizer')
  start(@CurrentMembership() m: Membership, @Body() dto: StartCircleDto) {
    return this.circles.start(m, dto.order);
  }

  @Post(':id/cycles/:n/close')
  @HttpCode(200)
  @CircleRole('organizer')
  close(
    @CurrentMembership() m: Membership,
    @Param('n') n: string,
    @Body() dto: CloseCycleDto,
  ) {
    return this.circles.closeCycle(m, n, dto.acknowledgeUnpaid);
  }

  /** The cycle's recipient confirms the pot reached them. */
  @Post(':id/cycles/:n/confirm-payout')
  @HttpCode(200)
  @CircleRole('member')
  confirmPayout(@CurrentMembership() m: Membership, @Param('n') n: string) {
    return this.circles.confirmPayout(m, n);
  }

  @Post(':id/leave')
  @HttpCode(204)
  @CircleRole('member')
  async leave(@CurrentMembership() m: Membership): Promise<void> {
    await this.circles.leave(m);
  }

  @Post(':id/cancel')
  @HttpCode(204)
  @CircleRole('organizer')
  async cancel(@CurrentMembership() m: Membership): Promise<void> {
    await this.circles.cancel(m);
  }

  @Post(':id/members/:userId/remove')
  @HttpCode(200)
  @CircleRole('organizer')
  removeMember(
    @CurrentMembership() m: Membership,
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() dto: RemoveMemberDto,
  ) {
    return this.circles.removeMember(m, userId, dto.reason);
  }

  /** How many slots (turns) a member holds; draft circles only. */
  @Put(':id/members/:userId/slots')
  @CircleRole('organizer')
  setSlots(
    @CurrentMembership() m: Membership,
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() dto: SetSlotsDto,
  ) {
    return this.circles.setSlots(m, userId, dto.slots);
  }

  /** Two members share one slot ("half seettu"); draft circles only. */
  @Put(':id/shared-slots')
  @CircleRole('organizer')
  shareSlot(@CurrentMembership() m: Membership, @Body() dto: ShareSlotDto) {
    return this.circles.shareSlot(m, dto.userIds);
  }

  /** The member and their partner hold one whole slot each again. */
  @Delete(':id/members/:userId/shared-slot')
  @CircleRole('organizer')
  stopSharing(
    @CurrentMembership() m: Membership,
    @Param('userId', new ParseUUIDPipe()) userId: string,
  ) {
    return this.circles.stopSharing(m, userId);
  }

  /** Ask another member to trade turns (CF-CE-05). */
  @Post(':id/swaps')
  @CircleRole('member')
  requestSwap(@CurrentMembership() m: Membership, @Body() dto: RequestSwapDto) {
    return this.swaps.request(m, dto.myCycle, dto.theirCycle);
  }

  @Post(':id/swaps/:swapId/accept')
  @HttpCode(200)
  @CircleRole('member')
  acceptSwap(
    @CurrentMembership() m: Membership,
    @Param('swapId') swapId: string,
  ) {
    return this.swaps.accept(m, swapId);
  }

  @Post(':id/swaps/:swapId/decline')
  @HttpCode(200)
  @CircleRole('member')
  declineSwap(
    @CurrentMembership() m: Membership,
    @Param('swapId') swapId: string,
    @Body() dto: SwapAnswerDto,
  ) {
    return this.swaps.decline(m, swapId, dto.reason);
  }

  @Post(':id/swaps/:swapId/approve')
  @HttpCode(200)
  @CircleRole('organizer')
  approveSwap(
    @CurrentMembership() m: Membership,
    @Param('swapId') swapId: string,
  ) {
    return this.swaps.approve(m, swapId);
  }

  @Post(':id/swaps/:swapId/reject')
  @HttpCode(200)
  @CircleRole('organizer')
  rejectSwap(
    @CurrentMembership() m: Membership,
    @Param('swapId') swapId: string,
    @Body() dto: SwapAnswerDto,
  ) {
    return this.swaps.reject(m, swapId, dto.reason);
  }

  @Post(':id/swaps/:swapId/cancel')
  @HttpCode(200)
  @CircleRole('member')
  cancelSwap(
    @CurrentMembership() m: Membership,
    @Param('swapId') swapId: string,
  ) {
    return this.swaps.cancel(m, swapId);
  }

  /** Organizer marks a missed payment as a default (CF-CE-11). */
  @Post(':id/cycles/:n/members/:userId/default')
  @HttpCode(200)
  @CircleRole('organizer')
  markDefault(
    @CurrentMembership() m: Membership,
    @Param('n') n: string,
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() dto: MarkDefaultDto,
  ) {
    return this.defaults.mark(m, n, userId, dto.note);
  }

  /** Settled later or marked by mistake: a correction with a reason. */
  @Post(':id/defaults/:entryId/withdraw')
  @HttpCode(200)
  @CircleRole('organizer')
  withdrawDefault(
    @CurrentMembership() m: Membership,
    @Param('entryId') entryId: string,
    @Body() dto: RejectContributionDto,
  ) {
    return this.defaults.withdraw(m, entryId, dto.reason);
  }

  /** PDF for a Mediation Board: the organizer for anyone, a member for themself. */
  @Get(':id/members/:userId/evidence-pack')
  @CircleRole('member')
  async evidencePack(
    @CurrentMembership() m: Membership,
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Res() res: Response,
  ): Promise<void> {
    const { pdf, fileName } = await this.defaults.evidencePack(m, userId);
    res
      .status(200)
      .set({
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'Content-Length': String(pdf.length),
        'Cache-Control': 'private, no-store',
      })
      .end(pdf);
  }

  @Get(':id/ledger')
  @CircleRole('member')
  ledger(@CurrentMembership() m: Membership, @Query() q: LedgerQueryDto) {
    return this.circles.ledgerEntries(m, q.scope);
  }
}

/** Invitations addressed to the signed-in member. */
@Controller('circle-invitations')
@UseGuards(JwtAuthGuard)
export class CircleInvitationsController {
  constructor(private readonly invitations: CircleInvitationsService) {}

  @Get()
  mine(@CurrentUser() user: AuthUser) {
    return this.invitations.mine(user.id);
  }

  @Post(':invitationId/accept')
  @HttpCode(200)
  accept(
    @CurrentUser() user: AuthUser,
    @Param('invitationId', new ParseUUIDPipe()) invitationId: string,
    @Body() dto: AcceptInvitationDto,
  ) {
    return this.invitations.accept(user.id, invitationId, dto);
  }

  @Post(':invitationId/decline')
  @HttpCode(204)
  async decline(
    @CurrentUser() user: AuthUser,
    @Param('invitationId', new ParseUUIDPipe()) invitationId: string,
  ): Promise<void> {
    await this.invitations.decline(user.id, invitationId);
  }
}

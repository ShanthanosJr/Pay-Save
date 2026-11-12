import 'dart:typed_data';

import '../../core/platform/analytics.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';

import '../../core/api/error_messages.dart';
import '../../core/auth/auth_controller.dart';
import '../../core/circles/circle_labels.dart';
import '../../core/theme/app_colors.dart';
import '../../core/theme/app_typography.dart';
import '../../core/trust/trust_api.dart';
import '../../core/widgets/ps_back_header.dart';
import '../../core/widgets/ps_button.dart';
import '../../core/widgets/ps_card.dart';
import '../../core/widgets/ps_forest_page.dart';
import '../../core/widgets/ps_icon_badge.dart';
import '../../core/widgets/ps_list_row.dart';
import '../../core/widgets/ps_section.dart';
import '../../core/widgets/ps_skeleton.dart';
import '../../core/widgets/ps_verified_badge.dart';
import '../../l10n/gen/app_localizations.dart';
import '../profile/profile_photo.dart';

enum _Shot { nicFront, nicBack, selfie }

/// Tier 1 identity check (CF-ID-03): both sides of the NIC and a selfie.
/// The photos go to the identity partner and are not kept by Pay&Save.
class VerifyIdentityScreen extends ConsumerStatefulWidget {
  const VerifyIdentityScreen({super.key});

  @override
  ConsumerState<VerifyIdentityScreen> createState() => _VerifyIdentityScreenState();
}

class _VerifyIdentityScreenState extends ConsumerState<VerifyIdentityScreen> {
  final _shots = <_Shot, Uint8List>{};
  bool _sending = false;

  Future<void> _take(_Shot shot) async {
    final picker = ref.read(imagePickerProvider);
    final file = await picker.pickImage(
      source: ImageSource.camera,
      preferredCameraDevice: shot == _Shot.selfie ? CameraDevice.front : CameraDevice.rear,
      maxWidth: 1600,
      maxHeight: 1600,
      imageQuality: 85,
    );
    if (file == null) return;
    final bytes = await file.readAsBytes();
    if (mounted) setState(() => _shots[shot] = bytes);
  }

  Future<void> _submit() async {
    final l10n = AppLocalizations.of(context);
    final messenger = ScaffoldMessenger.of(context);
    setState(() => _sending = true);
    try {
      final result = await ref.read(trustApiProvider).verifyIdentity(
            nicFront: _shots[_Shot.nicFront]!,
            nicBack: _shots[_Shot.nicBack]!,
            selfie: _shots[_Shot.selfie]!,
          );
      _shots.clear();
      ref.read(analyticsProvider).track('kyc_submitted', {'approved': result.verified});
      ref.invalidate(kycStateProvider);
      if (result.verified) {
        await ref.read(authControllerProvider.notifier).refreshProfile();
        messenger.showSnackBar(SnackBar(content: Text(l10n.kycApprovedToast)));
      }
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(messageFor(l10n, e))));
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final async = ref.watch(kycStateProvider);
    final state = async.value;

    return Scaffold(
      body: PsForestPage(
        header: PsBackHeader(title: l10n.kycTitle, backLabel: l10n.backLabel),
        children: [
          if (state == null && async.hasError) ...[
            Text(messageFor(l10n, async.error!), style: AppText.body),
            const SizedBox(height: AppSpace.m),
            PsButton(
              label: l10n.retryLabel,
              variant: PsButtonVariant.secondary,
              compact: true,
              expand: false,
              onPressed: () => ref.invalidate(kycStateProvider),
            ),
          ] else if (state == null)
            const PsSkeletonRows(count: 4, leading: PsSkeletonLeading.badge)
          else if (state.verified)
            _Verified(state: state)
          else ...[
            Text(l10n.kycIntro, style: AppText.body),
            const SizedBox(height: AppSpace.l),
            for (final (icon, text) in [
              (Icons.groups_rounded, l10n.kycWhyLarge),
              (Icons.looks_one_rounded, l10n.kycWhyEarly),
              (Icons.verified_user_rounded, l10n.kycWhyBadge),
            ])
              Padding(
                padding: const EdgeInsets.only(bottom: AppSpace.s),
                child: Row(children: [
                  PsIconBadge(icon: icon, tone: PsBadgeTone.mint, size: 32),
                  const SizedBox(width: AppSpace.m),
                  Expanded(child: Text(text, style: AppText.callout)),
                ]),
              ),
            const SizedBox(height: AppSpace.l),
            if (state.lastCheck != null && state.lastCheck!.status != KycStatus.approved)
              _LastCheck(check: state.lastCheck!),
            if (!state.available)
              PsCard(
                color: AppColors.infoSoft,
                child: Row(children: [
                  const Icon(Icons.schedule_rounded, color: AppColors.info),
                  const SizedBox(width: AppSpace.m),
                  Expanded(child: Text(l10n.kycUnavailable, style: AppText.callout)),
                ]),
              )
            else ...[
              PsSectionHeader(title: l10n.kycPhotosTitle),
              _ShotRow(
                icon: Icons.badge_rounded,
                title: l10n.kycNicFront,
                hint: l10n.kycNicFrontHint,
                taken: _shots.containsKey(_Shot.nicFront),
                onTap: () => _take(_Shot.nicFront),
              ),
              _ShotRow(
                icon: Icons.flip_rounded,
                title: l10n.kycNicBack,
                hint: l10n.kycNicBackHint,
                taken: _shots.containsKey(_Shot.nicBack),
                onTap: () => _take(_Shot.nicBack),
              ),
              _ShotRow(
                icon: Icons.face_rounded,
                title: l10n.kycSelfie,
                hint: l10n.kycSelfieHint,
                taken: _shots.containsKey(_Shot.selfie),
                onTap: () => _take(_Shot.selfie),
              ),
              const SizedBox(height: AppSpace.m),
              Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                const Icon(Icons.lock_rounded, size: 18, color: AppColors.inkMuted),
                const SizedBox(width: AppSpace.s),
                Expanded(child: Text(l10n.kycPrivacy, style: AppText.footnote)),
              ]),
              const SizedBox(height: AppSpace.xl),
              PsButton(
                label: l10n.kycSubmit,
                icon: Icons.verified_user_rounded,
                loading: _sending,
                onPressed: _shots.length == 3 && state.attemptsLeft > 0 && !_sending ? _submit : null,
              ),
              const SizedBox(height: AppSpace.s),
              Text(
                state.attemptsLeft > 0 ? l10n.kycAttemptsLeft(state.attemptsLeft) : l10n.kycNoAttempts,
                textAlign: TextAlign.center,
                style: AppText.footnote,
              ),
            ],
          ],
        ],
      ),
    );
  }
}

class _ShotRow extends StatelessWidget {
  const _ShotRow({required this.icon, required this.title, required this.hint, required this.taken, required this.onTap});

  final IconData icon;
  final String title;
  final String hint;
  final bool taken;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return PsListRow(
      icon: taken ? Icons.check_circle_rounded : icon,
      tone: taken ? PsBadgeTone.forest : PsBadgeTone.mint,
      title: title,
      subtitle: taken ? l10n.kycPhotoTaken : hint,
      trailing: Text(taken ? l10n.kycRetake : l10n.kycTakePhoto, style: AppText.label.copyWith(color: AppColors.forest700)),
      onTap: onTap,
    );
  }
}

class _Verified extends StatelessWidget {
  const _Verified({required this.state});

  final KycState state;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return PsCard(
      child: Column(children: [
        const PsIconBadge(icon: Icons.verified_user_rounded, size: 64),
        const SizedBox(height: AppSpace.m),
        Text(l10n.kycVerifiedTitle, style: AppText.title, textAlign: TextAlign.center),
        const SizedBox(height: AppSpace.s),
        const PsVerifiedBadge(),
        const SizedBox(height: AppSpace.m),
        Text(l10n.kycVerifiedBody, style: AppText.body, textAlign: TextAlign.center),
        if (state.verifiedAt != null) ...[
          const SizedBox(height: AppSpace.s),
          Text(l10n.kycVerifiedOn(dateTime(l10n, state.verifiedAt!)), style: AppText.footnote),
        ],
      ]),
    );
  }
}

class _LastCheck extends StatelessWidget {
  const _LastCheck({required this.check});

  final KycCheck check;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final review = check.status == KycStatus.needsReview;
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpace.l),
      child: PsCard(
        color: review ? AppColors.infoSoft : AppColors.warningSoft,
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Icon(review ? Icons.hourglass_top_rounded : Icons.error_outline_rounded, color: review ? AppColors.info : AppColors.warning),
          const SizedBox(width: AppSpace.m),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(review ? l10n.kycInReview : l10n.kycNotMatched, style: AppText.headline),
              const SizedBox(height: 2),
              for (final r in check.reasons) Text('• ${kycReasonLabel(l10n, r)}', style: AppText.footnote),
            ]),
          ),
        ]),
      ),
    );
  }
}

String kycReasonLabel(AppLocalizations l10n, String reason) => switch (reason) {
      'nic_unreadable' => l10n.kycReasonNicUnreadable,
      'nic_mismatch' => l10n.kycReasonNicMismatch,
      'name_mismatch' => l10n.kycReasonNameMismatch,
      'liveness_failed' || 'liveness_unknown' => l10n.kycReasonLiveness,
      _ => l10n.kycReasonFace,
    };

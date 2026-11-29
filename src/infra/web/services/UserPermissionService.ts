import { Inject, Injectable } from '@nestjs/common';
import * as moment from 'moment';
import { isAdminUserId } from 'src/admin/adminAccess';
import {
  adminMaxFileSizeMb,
  inactiveSubscriptionStatuses,
  maxNumberOfQuestionGenerationForFreePlanTier,
} from 'src/constants';
import { PermissionModel } from 'src/infra/db/models/PermissionsModel';
import { PaystackSubscriptionService } from 'src/integrations/paystack/services/PaystackSubscriptionService';
import { OneTimeSubscriptionQueryService } from 'src/query/services/OneTimeSubscriptionQueryService';
import { PermissionQueryService } from 'src/query/services/PermissionQueryService';
import { PlanPermissionQueryService } from 'src/query/services/PlanPermissionQueryService';
import { QuestionQueryService } from 'src/query/services/QuestionQueryService';
import { SubscriptionQueryService } from 'src/query/services/SubscriptionQueryService';

/**
 * What a person's plan allows: their active one-time or recurring subscription's permissions,
 * else the free plan's. Used by GET /permission and by admins uploading for a student (to apply
 * that student's file size limit).
 */
@Injectable()
export class UserPermissionService {
  constructor(
    @Inject(PaystackSubscriptionService)
    private paystackSubscriptionService: PaystackSubscriptionService,
    @Inject(SubscriptionQueryService)
    private subscriptionQueryService: SubscriptionQueryService,
    @Inject(PlanPermissionQueryService)
    private planPermissionQueryService: PlanPermissionQueryService,
    @Inject(PermissionQueryService)
    private permissionQueryService: PermissionQueryService,
    @Inject(QuestionQueryService)
    private questionQueryService: QuestionQueryService,
    @Inject(OneTimeSubscriptionQueryService)
    private oneTimeSubscriptionService: OneTimeSubscriptionQueryService,
  ) {}

  /** The plan's permission row: `planType` and the `permissions` JSON the app reads. */
  async forUser(userId: string): Promise<PermissionModel> {
    if (await isAdminUserId(userId)) return await this.adminPlan();

    const recurringSubscriptionDetails =
      await this.subscriptionQueryService.findByUserId(userId);

    const oneTimeSubscriptionDetails =
      await this.oneTimeSubscriptionService.findByUserId(userId);

    // user might have a recurring or one time subscription
    if (recurringSubscriptionDetails || oneTimeSubscriptionDetails) {
      //active one time sub
      const userHasActiveOneTimeSubscription = !oneTimeSubscriptionDetails
        ? false
        : moment(oneTimeSubscriptionDetails?.expiresOn).isAfter(
            moment(),
            'day',
          );

      const userRecurringSubscriptionStatus = !recurringSubscriptionDetails
        ? null
        : (
            await this.paystackSubscriptionService.fetchSubscriptionBySubscriptionCode(
              recurringSubscriptionDetails?.subscriptionCode,
            )
          ).subscrptionInformation.status;

      // active recurring sub
      const userHasActiveRecurringSubscription =
        !userRecurringSubscriptionStatus
          ? false
          : !inactiveSubscriptionStatuses.includes(
              userRecurringSubscriptionStatus,
            );

      if (
        userHasActiveOneTimeSubscription ||
        userHasActiveRecurringSubscription
      ) {
        let planCodeToUse: string;

        if (userHasActiveOneTimeSubscription) {
          planCodeToUse = oneTimeSubscriptionDetails.planCode;
        } else if (userHasActiveRecurringSubscription) {
          const subscriptionDetails =
            await this.paystackSubscriptionService.fetchSubscriptionBySubscriptionCode(
              recurringSubscriptionDetails.subscriptionCode,
            );

          planCodeToUse = subscriptionDetails.planInformation.planCode;
        } else {
          return await this.freePlan(userId);
        }

        const planPermission =
          await this.planPermissionQueryService.findPlanPermissionByPlanId(
            planCodeToUse,
          );

        const permission = await this.permissionQueryService.findPermissionById(
          planPermission.permissionId,
        );

        const modifiedPermissions = permission.permissions
          ? (permission.permissions as any)
          : {};
        modifiedPermissions.maxGenerationReached = false;

        permission.permissions = modifiedPermissions;

        return permission;
      } else {
        // return free plan permissions
        return await this.freePlan(userId);
      }
    } else {
      // return free plan permissions
      return await this.freePlan(userId);
    }
  }

  /**
   * Admin accounts: everything switched on and nothing counted, whatever plan they have paid for.
   * Built on the highest plan's row so any setting added later comes along too.
   */
  private async adminPlan(): Promise<PermissionModel> {
    let permission: PermissionModel | null = null;
    for (const planType of ['premium', 'standard', 'free'] as const) {
      permission = await this.permissionQueryService
        .findPermissionByPlanType(planType)
        .catch(() => null);
      if (permission) break;
    }
    if (!permission) permission = PermissionModel.build({ planType: 'premium' } as any);

    let base: Record<string, unknown> = {};
    const stored = permission.permissions as unknown;
    if (stored && typeof stored === 'object') base = { ...(stored as object) };
    else if (typeof stored === 'string') {
      try {
        base = { ...JSON.parse(stored) };
      } catch {
        base = {};
      }
    }
    const maxQA = Number(base.maxQA);
    permission.permissions = {
      ...base,
      maxQA: Number.isFinite(maxQA) && maxQA > 30 ? maxQA : 30,
      maxGenerationReached: false,
      canUseAdvancedPreferences: true,
      canGenerateMultipleChoice: true,
      canGenerateFlashcards: true,
      canDiscuss: true,
      maxFileSizeAllowed: adminMaxFileSizeMb,
    } as any;
    return permission;
  }

  private async freePlan(userId: string) {
    const permission =
      await this.permissionQueryService.findPermissionByPlanType('free');

    const numberOfQuestionsGeneratedForCurrentMonth =
      await this.questionQueryService.getUserQuestionsCountForCurrentMonth(
        userId,
      );

    const modifiedPermissions = permission.permissions
      ? (permission.permissions as any)
      : {};

    modifiedPermissions.maxGenerationReached =
      numberOfQuestionsGeneratedForCurrentMonth >=
      maxNumberOfQuestionGenerationForFreePlanTier
        ? true
        : false;

    permission.permissions = modifiedPermissions;

    return permission;
  }
}

import { Inject, Injectable } from '@nestjs/common';
import * as moment from 'moment';
import {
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

import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  mixin,
} from '@nestjs/common';
import { VerifiedTokenModel } from 'src/infra/auth/models/VerifiedTokenModel';
import { FeatureKey, isFeatureOn } from './featureFlags';

export const FEATURE_OFF = 'FEATURE_OFF';

/**
 * Lets a request through only when the feature is switched on for the signed-in person.
 * Use after AuthGuard, at the same level: `@UseGuards(AuthGuard, RequireFeature('visualize'))`.
 * The email comes from the verified sign-in token, never from what the browser sends.
 */
export const RequireFeature = (key: FeatureKey) => {
  @Injectable()
  class FeatureGuard implements CanActivate {
    async canActivate(context: ExecutionContext) {
      const user = context.switchToHttp().getRequest()['user'] as
        | VerifiedTokenModel
        | undefined;
      if (await isFeatureOn(key, user?.email)) return true;
      throw new HttpException(
        { code: FEATURE_OFF, message: 'This feature is not available yet.' },
        HttpStatus.NOT_FOUND,
      );
    }
  }
  return mixin(FeatureGuard);
};

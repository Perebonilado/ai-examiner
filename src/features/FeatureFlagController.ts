import {
  Body,
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Param,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { AdminGuard } from 'src/admin/AdminGuard';
import { AuthGuard } from 'src/infra/auth/guards/AuthGuard';
import { VerifiedTokenModel } from 'src/infra/auth/models/VerifiedTokenModel';
import { featuresFor, listFeatures, setFeature } from './featureFlags';

/** What the app asks before showing a feature: the ones that are on for the signed-in person. */
@Controller('features')
export class FeatureFlagController {
  @UseGuards(AuthGuard)
  @Get()
  public async mine(@Req() request: Request) {
    const user = request['user'] as VerifiedTokenModel;
    return { features: await featuresFor(user?.email) };
  }
}

/** The admin dashboard's Features page: see every feature and choose who it is on for. */
@Controller('admin/features')
@UseGuards(AdminGuard)
export class FeatureFlagAdminController {
  @Get()
  public async list(@Req() request: Request) {
    return {
      you: (request['user'] as VerifiedTokenModel).email,
      features: await listFeatures(),
    };
  }

  @Put(':key')
  public async set(
    @Req() request: Request,
    @Param('key') key: string,
    @Body() body: { mode?: unknown; emails?: unknown },
  ) {
    const by = (request['user'] as VerifiedTokenModel).email;
    try {
      return { you: by, features: await setFeature(key, body ?? {}, by) };
    } catch (error) {
      throw new HttpException(
        String(error?.message ?? 'That could not be saved.'),
        HttpStatus.BAD_REQUEST,
      );
    }
  }
}

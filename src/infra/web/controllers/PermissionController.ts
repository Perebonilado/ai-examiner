import {
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Inject,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { AuthGuard } from 'src/infra/auth/guards/AuthGuard';
import { VerifiedTokenModel } from 'src/infra/auth/models/VerifiedTokenModel';
import { UserPermissionService } from '../services/UserPermissionService';

@Controller('permission')
export class PermissionController {
  constructor(
    @Inject(UserPermissionService)
    private userPermissionService: UserPermissionService,
  ) {}

  @UseGuards(AuthGuard)
  @Get('')
  public async getUserPermissions(@Req() request: Request) {
    try {
      const userToken = request['user'] as VerifiedTokenModel;
      const permission = await this.userPermissionService.forUser(
        userToken.sub,
      );
      return permission.permissions;
    } catch (error) {
      throw new HttpException(
        error?.response ?? 'Failed to get user permissions',
        HttpStatus.BAD_REQUEST,
      );
    }
  }
}

import {
  Controller,
  Delete,
  Get,
  Header,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Request,
  Query,
  UseGuards,
  Body,
} from '@nestjs/common';
import { UsersService } from './users.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { UpdateAdminUserDto } from './dto/update-admin-user.dto';
import { RegisterDto } from '../auth/dto/register.dto';

import { AuditService, auditContext } from '../audit/audit.service';

@Controller('users')
@UseGuards(JwtAuthGuard)
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly audit: AuditService,
  ) {}

  @Get('admin/audit-events')
  @Header('Cache-Control', 'no-store')
  @UseGuards(RolesGuard)
  @Roles('admin')
  listAudit(@Query() query: Record<string, unknown>, @Request() request) {
    return this.audit.list(query, auditContext(request));
  }

  @Get('profile')
  getProfile(@Request() request) {
    return this.usersService.getPublicProfile(request.user.userId);
  }

  @Get('admin/accounts')
  @UseGuards(RolesGuard)
  @Roles('admin')
  listAccounts() {
    return this.usersService.listAdminAccounts();
  }

  @Post('admin/accounts')
  @UseGuards(RolesGuard)
  @Roles('admin')
  createAccount(@Body() dto: RegisterDto, @Request() request) {
    return this.usersService.createAdminAccount(dto, auditContext(request));
  }

  @Patch('admin/accounts/:id')
  @UseGuards(RolesGuard)
  @Roles('admin')
  updateAccount(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateAdminUserDto,
    @Request() request,
  ) {
    return this.usersService.updateAdminAccount(
      id,
      request.user.userId,
      dto,
      auditContext(request),
    );
  }

  @Delete('admin/accounts/:id')
  @UseGuards(RolesGuard)
  @Roles('admin')
  deleteAccount(@Param('id', ParseIntPipe) id: number, @Request() request) {
    return this.usersService.deleteAdminAccount(id, request.user.userId, auditContext(request));
  }
}

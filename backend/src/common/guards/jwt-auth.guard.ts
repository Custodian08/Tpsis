import { Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {}

@Injectable()
export class OptionalJwtAuthGuard extends JwtAuthGuard {
  // Logout must clear the cookie even when it is missing, expired or cannot be verified.
  handleRequest<TUser = unknown>(_error: unknown, user: TUser): TUser {
    return user;
  }
}

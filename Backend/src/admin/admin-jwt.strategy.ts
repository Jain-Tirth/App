import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import { AdminTokenPayload } from './admin-auth.types';

/**
 * Verifies the admin access token, then reads the account's current session
 * version in one primary-key lookup. A password reset bumps that version, so
 * every admin token issued before it is refused on the next request. A token
 * without the `sv` claim (issued before this check existed) counts as 0, like
 * member tokens.
 */
@Injectable()
export class AdminJwtStrategy extends PassportStrategy(Strategy, 'admin-jwt') {
  constructor(private readonly db: DatabaseService) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: env.admin.jwtSecret,
    });
  }

  async validate(payload: AdminTokenPayload): Promise<AdminTokenPayload> {
    const result = await this.db.query(
      `SELECT "sessionVersion", "role" FROM "Users" WHERE "id" = $1`,
      [payload.sub],
    );
    const admin = result.rows[0];

    // The role is read from the database, not trusted from the token: a demoted admin loses access at once.
    if (!admin || admin.role !== 'admin' || admin.sessionVersion !== (payload.sv ?? 0)) {
      throw new UnauthorizedException('Your session has ended. Log in again.');
    }

    return payload;
  }
}

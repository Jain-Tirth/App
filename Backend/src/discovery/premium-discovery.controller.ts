import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ApprovedProfileGuard } from '../profiles/profile-status.guards';
import { AdvancedSearchQueryDto, RunSavedSearchQueryDto, SaveSearchDto } from './dto/premium-search.dto';
import { PremiumDiscoveryService } from './premium-discovery.service';

/** Prime discovery: advanced filters, who viewed me, saved searches. Each route checks its own entitlement. */
@UseGuards(JwtAuthGuard, ApprovedProfileGuard)
@Controller('discovery')
export class PremiumDiscoveryController {
  constructor(private readonly premium: PremiumDiscoveryService) {}

  /** Same shape as `/discovery/search`, plus the Prime filters (which need `discovery.advancedFilters`). */
  @Get('advanced-search')
  advancedSearch(@CurrentUser() user: AuthenticatedUser, @Query() query: AdvancedSearchQueryDto) {
    return this.premium.search(user, query);
  }

  @Get('viewers')
  viewers(@CurrentUser() user: AuthenticatedUser) {
    return this.premium.viewers(user);
  }

  @Get('saved-searches')
  async list(@CurrentUser() user: AuthenticatedUser) {
    return { items: await this.premium.listSaved(user) };
  }

  @HttpCode(201)
  @Post('saved-searches')
  save(@CurrentUser() user: AuthenticatedUser, @Body() dto: SaveSearchDto) {
    return this.premium.save(user, dto.name, dto.filters);
  }

  @HttpCode(204)
  @Delete('saved-searches/:id')
  async remove(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.premium.remove(user, id);
  }

  @Get('saved-searches/:id/results')
  run(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: RunSavedSearchQueryDto,
  ) {
    const { limit, cursor, onlyNew } = query;
    return this.premium.run(user, id, { limit, cursor }, onlyNew === true);
  }
}

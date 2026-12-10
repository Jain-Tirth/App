import { Body, Controller, Delete, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { DevicesService } from './devices.service';
import { RegisterDeviceDto } from './dto/register-device.dto';

/** Native app installs of the signed-in member. */
@UseGuards(JwtAuthGuard)
@Controller('devices')
export class DevicesController {
  constructor(private readonly devices: DevicesService) {}

  @Post()
  register(@CurrentUser() user: AuthenticatedUser, @Body() dto: RegisterDeviceDto) {
    return this.devices.register(user.sub, dto);
  }

  @HttpCode(204)
  @Delete(':deviceId')
  async unregister(@CurrentUser() user: AuthenticatedUser, @Param('deviceId') deviceId: string): Promise<void> {
    await this.devices.unregister(user.sub, deviceId.slice(0, 128));
  }
}

import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import type { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ProfileRefPipe } from '../discovery/profile-ref.pipe';
import { ChatService } from './chat.service';
import {
  BlockDto,
  ConversationsQueryDto,
  MarkReadDto,
  MessagesQueryDto,
  OpenConversationDto,
  ReportConversationDto,
  SendMessageDto,
} from './dto/chat.dto';

/** Chat over REST (spec/06 7.3: sockets are an optimisation, REST always works). */
@UseGuards(JwtAuthGuard)
@Controller('chat')
export class ChatController {
  constructor(private readonly chat: ChatService) {}

  @Get('conversations')
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ConversationsQueryDto) {
    return this.chat.list(user.sub, query.cursor, query.limit);
  }

  @HttpCode(200)
  @Post('conversations')
  open(@CurrentUser() user: AuthenticatedUser, @Body() dto: OpenConversationDto) {
    return this.chat.open(user.sub, dto.profileRef);
  }

  @Get('conversations/:id')
  get(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.chat.conversation(user.sub, id);
  }

  @Get('conversations/:id/messages')
  messages(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Query() query: MessagesQueryDto) {
    return this.chat.messages(user.sub, id, query);
  }

  /** 201 for a new message, 200 for a replay of the same clientMessageId. */
  @Post('conversations/:id/messages')
  async send(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: SendMessageDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.chat.send(user.sub, id, dto);
    response.status(result.replayed ? 200 : 201);
    return result.message;
  }

  @HttpCode(200)
  @Post('conversations/:id/read')
  read(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() dto: MarkReadDto) {
    return this.chat.markRead(user.sub, id, dto.upToMessageId);
  }

  @HttpCode(200)
  @Post('conversations/:id/report')
  report(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() dto: ReportConversationDto) {
    return this.chat.report(user.sub, id, dto);
  }

  @HttpCode(204)
  @Delete('messages/:id')
  async remove(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string): Promise<void> {
    await this.chat.deleteMessage(user.sub, id);
  }
}

/** Blocking (spec/06 10.1). */
@UseGuards(JwtAuthGuard)
@Controller('blocks')
export class BlocksController {
  constructor(private readonly chat: ChatService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.chat.blocks(user.sub);
  }

  @HttpCode(200)
  @Post()
  block(@CurrentUser() user: AuthenticatedUser, @Body() dto: BlockDto) {
    return this.chat.block(user.sub, dto.profileRef);
  }

  @HttpCode(200)
  @Delete(':profileRef')
  unblock(@CurrentUser() user: AuthenticatedUser, @Param('profileRef', ProfileRefPipe) profileRef: string) {
    return this.chat.unblock(user.sub, profileRef);
  }
}

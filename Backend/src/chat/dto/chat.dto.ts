import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { MAX_MESSAGE_LENGTH, REPORT_REASONS, type ReportReason } from '../chat-rules';

const PROFILE_REF = /^[0-9a-f]{32}$/;

export class OpenConversationDto {
  @IsString()
  @Matches(PROFILE_REF)
  profileRef!: string;
}

export class SendMessageDto {
  /** Client-generated id; a retry with the same id never creates a second message. */
  @IsUUID()
  clientMessageId!: string;

  @IsString()
  @MaxLength(MAX_MESSAGE_LENGTH * 2)
  content!: string;

  /** Set after the member confirmed sharing contact details. */
  @IsOptional()
  @IsBoolean()
  confirmContact?: boolean;
}

export class MessagesQueryDto {
  @IsOptional()
  @IsUUID()
  before?: string;

  @IsOptional()
  @IsUUID()
  after?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class ConversationsQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

export class MarkReadDto {
  @IsOptional()
  @IsUUID()
  upToMessageId?: string;
}

export class ReportConversationDto {
  @IsIn(REPORT_REASONS)
  reasonCode!: ReportReason;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  details?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  messageIds?: string[];
}

export class BlockDto {
  @IsString()
  @Matches(PROFILE_REF)
  profileRef!: string;
}

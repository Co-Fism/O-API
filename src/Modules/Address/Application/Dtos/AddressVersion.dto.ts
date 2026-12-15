import { ApiProperty } from '@nestjs/swagger';
import { IsInt, Min } from 'class-validator';

export class AddressVersionDto {
  @ApiProperty({ description: 'Current aggregate version; stale writes are rejected with HTTP 409.' })
  @IsInt()
  @Min(1)
  expectedVersion!: number;
}

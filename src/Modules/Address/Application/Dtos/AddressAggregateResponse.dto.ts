import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class AddressAggregateResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() ownerUserId!: string;
  @ApiProperty() label!: string;
  @ApiProperty() location!: Record<string, unknown>;
  @ApiProperty() details!: Record<string, unknown>;
  @ApiPropertyOptional({ nullable: true }) postalCode!: string | null;
  @ApiProperty() buyer!: { fullName: string; phone: string };
  @ApiProperty() recipient!: { fullName: string; phone: string; sameAsBuyer: boolean };
  @ApiProperty() isDefault!: boolean;
  @ApiProperty() version!: number;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}

export class AddressAggregatePageResponseDto {
  @ApiProperty({ type: [AddressAggregateResponseDto] }) items!: AddressAggregateResponseDto[];
  @ApiPropertyOptional({ nullable: true }) nextCursor!: string | null;
}

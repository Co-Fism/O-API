import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export interface AddressGeographicAreaResponse {
  id?: string;
  name: string;
}

export interface AddressLocationResponse {
  countryCode: string;
  province?: AddressGeographicAreaResponse;
  city?: AddressGeographicAreaResponse;
  district?: AddressGeographicAreaResponse;
  region?: AddressGeographicAreaResponse;
}

export interface AddressDetailsResponse {
  addressLine: string;
  street?: string;
  alley?: string;
  plaque?: string;
  unit?: string;
  buildingName?: string;
  deliveryInstructions?: string;
}

export interface AddressIdentityResponse {
  fullName: string;
  phone: string;
}

export class AddressAggregateResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() ownerUserId!: string;
  @ApiProperty() label!: string;
  @ApiProperty() location!: AddressLocationResponse;
  @ApiProperty() details!: AddressDetailsResponse;
  @ApiPropertyOptional({ nullable: true }) postalCode!: string | null;
  /** Address-scoped sender snapshot. The legacy buyer.fullName mirrors this value for compatibility. */
  @ApiProperty({ description: 'Sender name snapshot for this address; independent from the canonical User account full name.' })
  senderFullName!: string;
  @ApiProperty({ description: 'Legacy buyer identity shape. buyer.fullName mirrors senderFullName for compatibility.' })
  buyer!: AddressIdentityResponse;
  @ApiProperty() recipient!: AddressIdentityResponse & { sameAsBuyer: boolean };
  @ApiProperty() isDefault!: boolean;
  @ApiProperty() version!: number;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
  @ApiPropertyOptional({ description: 'Returned only when the User module completed the sender profile and revoked the previous sessions.' }) accessToken?: string;
}

export class AddressAggregatePageResponseDto {
  @ApiProperty({ type: [AddressAggregateResponseDto] }) items!: AddressAggregateResponseDto[];
  @ApiPropertyOptional({ nullable: true }) nextCursor!: string | null;
}

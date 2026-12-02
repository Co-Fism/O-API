import type { SellerTagProps } from '../ValueObjects/SellerTag.value-object.js';

export class SellerTagAssignedEvent {
  constructor(
    public readonly sellerId: string,
    public readonly tag: SellerTagProps,
  ) {}
}

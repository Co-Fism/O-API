export class SellerTagRemovedEvent {
  constructor(
    public readonly sellerId: string,
    public readonly tagKey: string,
    public readonly removedBy: string,
  ) {}
}

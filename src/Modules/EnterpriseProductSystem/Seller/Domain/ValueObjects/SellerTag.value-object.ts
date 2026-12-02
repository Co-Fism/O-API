import { SellerException } from '../Exceptions/Seller.exception.js';
import { SellerTagSource } from '../Enums/SellerTagSource.enum.js';

export interface SellerTagProps {
  key: string;
  label: string;
  source: SellerTagSource;
  assignedBy: string;
  assignedAt: Date;
}

export class SellerTag {
  private constructor(
    private readonly key: string,
    private readonly label: string,
    private readonly source: SellerTagSource,
    private readonly assignedBy: string,
    private readonly assignedAt: Date,
  ) {}

  static create(props: Omit<SellerTagProps, 'assignedAt'> & { assignedAt?: Date }): SellerTag {
    const key = props.key?.trim().toLowerCase();
    const label = props.label?.trim();
    if (!key || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key) || key.length > 64) {
      throw new SellerException('Seller tag key must be a lowercase kebab-case identifier');
    }
    if (!label || label.length > 80) {
      throw new SellerException('Seller tag label must contain between 1 and 80 characters');
    }
    if (!props.assignedBy?.trim() || props.assignedBy.length > 64) {
      throw new SellerException('Seller tag assigner is invalid');
    }
    if (!Object.values(SellerTagSource).includes(props.source)) {
      throw new SellerException('Seller tag source is invalid');
    }
    return new SellerTag(key, label, props.source, props.assignedBy, props.assignedAt ?? new Date());
  }

  static restore(props: SellerTagProps): SellerTag {
    return SellerTag.create(props);
  }

  getKey(): string { return this.key; }

  toPrimitives(): SellerTagProps {
    return {
      key: this.key,
      label: this.label,
      source: this.source,
      assignedBy: this.assignedBy,
      assignedAt: new Date(this.assignedAt),
    };
  }
}

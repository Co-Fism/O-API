import {
  SellerApplicationException,
  SellerApplicationErrorReason,
} from '../Exceptions/SellerApplication.exception.js';

export class SellerApplicationProfile {
  private constructor(
    private readonly value: Readonly<Record<string, unknown>>,
  ) {}

  static create(
    input: Record<string, unknown> | null | undefined,
  ): SellerApplicationProfile {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw SellerApplicationException.ex(
        SellerApplicationErrorReason.INVALID_PROFILE,
      );
    }

    const copy = JSON.parse(JSON.stringify(input)) as Record<string, unknown>;

    if (JSON.stringify(copy).length > 50000) {
      throw SellerApplicationException.ex(
        SellerApplicationErrorReason.FIELD_TOO_LONG,
        'profile',
      );
    }

    for (const [key, value] of Object.entries(copy)) {
      if (!key.trim() || key.length > 80 || value === undefined) {
        throw SellerApplicationException.ex(
          SellerApplicationErrorReason.INVALID_PROFILE,
          key,
        );
      }
    }

    return new SellerApplicationProfile(copy);
  }

  toPrimitives(): Record<string, unknown> {
    return JSON.parse(JSON.stringify(this.value)) as Record<string, unknown>;
  }

  isEmpty(): boolean {
    return Object.keys(this.value).length === 0;
  }
}

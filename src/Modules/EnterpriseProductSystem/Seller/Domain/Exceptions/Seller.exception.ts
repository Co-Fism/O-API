import { DomainException } from '../../../../../Shared/Exceptions/DomainException.js';

export class SellerException extends DomainException {
  readonly code = 'SELLER_DOMAIN_ERROR';

  constructor(message: string) {
    super(message);
  }
}

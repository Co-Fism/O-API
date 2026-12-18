import { UserStatus } from '../../Domain/Enums/Status.enum.js';
import { AccountControlStatus } from '../../../PlatformControlCenter/Users/PCCUsers/Domain/Enums/PCCUsers.enums.js';
import { ConflictException } from '@nestjs/common';

/** Explicit compatibility mapping at the application boundary; User Domain stays PCC-agnostic. */
export function toAccountControlStatus(status: UserStatus): AccountControlStatus {
  switch (status) {
    case UserStatus.ACTIVE: return AccountControlStatus.ACTIVE;
    case UserStatus.BLOCKED: return AccountControlStatus.LOCKED;
    case UserStatus.SUSPENDED: return AccountControlStatus.SUSPENDED;
    case UserStatus.INACTIVE: return AccountControlStatus.DISABLED;
    case UserStatus.DELETED: return AccountControlStatus.DELETED;
    case UserStatus.PENDING: return AccountControlStatus.DISABLED;
    default: throw new ConflictException('Unsupported legacy User status during PCCUsers provisioning.');
  }
}

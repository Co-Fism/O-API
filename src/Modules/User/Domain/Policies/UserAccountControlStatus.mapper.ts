import { UserStatus } from '../Enums/Status.enum.js';
import { AccountControlStatus } from '../../../PlatformControlCenter/Users/PCCUsers/Domain/Enums/PCCUsers.enums.js';

/** Explicit compatibility mapping; never cast legacy UserStatus into PCC status. */
export function toAccountControlStatus(status: UserStatus): AccountControlStatus {
  switch (status) {
    case UserStatus.ACTIVE: return AccountControlStatus.ACTIVE;
    case UserStatus.BLOCKED: return AccountControlStatus.LOCKED;
    case UserStatus.SUSPENDED: return AccountControlStatus.SUSPENDED;
    case UserStatus.INACTIVE: return AccountControlStatus.DISABLED;
    case UserStatus.DELETED: return AccountControlStatus.DELETED;
    case UserStatus.PENDING: return AccountControlStatus.DISABLED;
    default: throw new Error('Unsupported legacy User status during PCCUsers provisioning.');
  }
}

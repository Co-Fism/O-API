import { UserRole } from "../Enums/Role.enum.js";
import { InvalidRoleException, RoleErrorReason } from "../Exceptions/Role.exception.js";

class RoleVO {
    private constructor(private readonly value: UserRole) { }
    static create(value: string): RoleVO {
        if (!value) {
            throw InvalidRoleException.ex(RoleErrorReason.REQUIRED);
        }
        if (!Object.values(UserRole).includes(value as UserRole)) {
            throw InvalidRoleException.ex(RoleErrorReason.INVALID_ROLE);
        }

        return new RoleVO(value as UserRole);
    }
    static fromEnum(value: UserRole): RoleVO {
        return new RoleVO(value);
    }


    isAdmin(): boolean {
        return this.value === UserRole.ADMIN || this.value === UserRole.DEVELOPER;
    }

    isSeller(): boolean {
        return this.value === UserRole.SELLER;
    }

    isCustomer(): boolean {
        // USER is retained as a legacy customer role for existing accounts.
        return this.value === UserRole.CUSTOMER || this.value === UserRole.USER;
    }

    isSupport(): boolean {
        return this.value === UserRole.SUPPORT;
    }

    isBot(): boolean {
        return this.value === UserRole.BOT;
    }
    isDeveloper(): boolean {
        return this.value === UserRole.DEVELOPER;
    }
    
    canManageUsers(): boolean {
        return this.isAdmin() || this.isDeveloper();
    }

    canCreateProduct(): boolean {
        return this.isAdmin() || this.isSeller();
    }

    canDeleteProduct(): boolean {
        return this.isAdmin();
    }

    canManageOrders(): boolean {
        return this.isAdmin() || this.isSeller() || this.isSupport();
    }

    canPurchase(): boolean {
        return true;
    }

    canAccessAdminPanel(): boolean {
        return this.isAdmin() || this.isSupport();
    }

    canBeModifiedUPE(): boolean {
        return !this.isBot();
    }

    getValue(): UserRole {
        return this.value;
    }

    equals(other: RoleVO): boolean {
        return this.value === other.value;
    }

    toString(): string {
        return this.value;
    }
}
export { RoleVO }
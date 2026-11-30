//import from shared/exception
import { DomainException } from "../../../../Shared/Exceptions/DomainException.js";
export enum SubRoleErrorReason {
    NOT_CUSTOMER="user is not customer for upgrade to customer levels",
    NOT_SELLER="user is not seller for upgrade to seller levels",
    NOT_ADMIN="user is not admin for upgrade to admin levels",
    ADMIN_ACCESS_DEFINED="You Can not change because no access",
    SELF="you can not change youself level"
}
export class InvalidSubRoleException extends DomainException {
    readonly code = 'USER_INVALID_SUBROLE';
    constructor(reason: SubRoleErrorReason) {
        super(`USER_INVALID_SUBROLE: ${reason}`);
    }

}

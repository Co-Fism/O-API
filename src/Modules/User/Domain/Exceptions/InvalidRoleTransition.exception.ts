import { DomainException } from "../../../../Shared/Exceptions/DomainException.js";

class InvalidRoleTransitionException extends DomainException {
    readonly code = 'USER_INVALID_ROLE_TRANSITION';

    constructor(reason: string) {
        super(`USER_INVALID_ROLE_TRANSITION:${reason}`);
    }
}

export { InvalidRoleTransitionException };

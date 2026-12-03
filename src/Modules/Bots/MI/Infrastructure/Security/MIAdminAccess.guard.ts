import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { IUserRepository } from '../../../../User/Domain/Repositories/User.repository.interface.js';
import { UserId } from '../../../../User/Domain/ValueObjects/UserId.vo.js';
import { UserRole } from '../../../../User/Domain/Enums/Role.enum.js';
import { AdminLevel } from '../../../../User/Domain/Enums/AdminLevel.enum.js';

type AuthenticatedRequest = { user?: { sub?: string } };

@Injectable()
export class MIAdminAccessGuard implements CanActivate {
    constructor(@Inject('IUserRepository') private readonly users: IUserRepository) {}

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const subject = context.switchToHttp().getRequest<AuthenticatedRequest>().user?.sub;
        if (!subject) throw new ForbiddenException();
        let id: UserId;
        try { id = UserId.createFromPlain(subject); } catch { throw new ForbiddenException(); }
        const user = await this.users.findById(id);
        if (!user || !user.canLogin()) throw new ForbiddenException();
        const role = user.getRole().getValue();
        const allowed = role === UserRole.DEVELOPER
            || (role === UserRole.ADMIN && [AdminLevel.HIGH_ACCESS, AdminLevel.OWNER].includes(user.getAdminLevel() as AdminLevel));
        if (!allowed) throw new ForbiddenException('MI access requires a high-access admin, owner or developer account.');
        return true;
    }
}

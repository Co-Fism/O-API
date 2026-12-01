import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { IUserRepository } from '../../Modules/User/Domain/Repositories/User.repository.interface.js';
import { UserId } from '../../Modules/User/Domain/ValueObjects/UserId.vo.js';
import { UserRole } from '../../Modules/User/Domain/Enums/Role.enum.js';
import { AdminLevel } from '../../Modules/User/Domain/Enums/AdminLevel.enum.js';

type AuthenticatedRequest = {
    user?: { sub?: string };
};

@Injectable()
export class InfrastructureMetricsAccessGuard implements CanActivate {
    constructor(
        @Inject('IUserRepository')
        private readonly users: IUserRepository,
    ) {}

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
        const subject = request.user?.sub;
        if (!subject) throw new ForbiddenException();

        let userId: UserId;
        try {
            userId = UserId.createFromPlain(subject);
        } catch {
            throw new ForbiddenException();
        }

        const user = await this.users.findById(userId);
        if (!user || !user.canLogin()) throw new ForbiddenException();

        const role = user.getRole().getValue();
        const allowed = role === UserRole.DEVELOPER
            || (role === UserRole.ADMIN
                && [AdminLevel.HIGH_ACCESS, AdminLevel.OWNER].includes(user.getAdminLevel() as AdminLevel));

        if (!allowed) throw new ForbiddenException('Only high-access admins, owners and developers can access infrastructure metrics.');
        return true;
    }
}

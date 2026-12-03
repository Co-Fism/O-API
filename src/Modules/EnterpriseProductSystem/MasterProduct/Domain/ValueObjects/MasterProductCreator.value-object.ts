import { MasterProductCreatorRole } from '../Enums/MasterProductCreatorRole.enum.js';
import { MasterProductException, MasterProductErrorReason } from '../Exceptions/MasterProduct.exception.js';

export class MasterProductCreator {
    private constructor(
        public readonly actorId: string,
        public readonly role: MasterProductCreatorRole,
    ) { Object.freeze(this); }

    static create(actorId: string, role: MasterProductCreatorRole): MasterProductCreator {
        const normalizedActorId = actorId?.trim();
        if (!normalizedActorId) throw MasterProductException.ex(MasterProductErrorReason.CREATOR_REQUIRED);
        if (!Object.values(MasterProductCreatorRole).includes(role)) {
            throw MasterProductException.ex(MasterProductErrorReason.FORBIDDEN_CREATOR);
        }
        return new MasterProductCreator(normalizedActorId, role);
    }

    equals(other: MasterProductCreator): boolean {
        return this.actorId === other.actorId && this.role === other.role;
    }

    toPrimitives(): { actorId: string; role: MasterProductCreatorRole } {
        return { actorId: this.actorId, role: this.role };
    }
}

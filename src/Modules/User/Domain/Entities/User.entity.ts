import { UserRole } from "../Enums/Role.enum.js";
import { UserStatus } from "../Enums/Status.enum.js";
import { UsernameChangedEvent } from "../Events/UsernameChanged.event.js";
import { UsernameSameAsOldException } from "../Exceptions/UsernameSameAsOld.exception.js";
import { Email } from "../ValueObjects/Email.vo.js";
import { Fullname } from "../ValueObjects/Fullname.vo.js";
import { Password } from "../ValueObjects/Password.vo.js";
import { Phonenumber } from "../ValueObjects/Phonenumber.vo.js";
import { RoleVO } from "../ValueObjects/Role.vo.js";
import { StatusVO } from "../ValueObjects/Status.vo.js";
import { UserId } from "../ValueObjects/UserId.vo.js";
import { Username } from "../ValueObjects/Username.vo.js";
import { CreateUserProps, RestoreUserProps } from "./User.props.js";
import { AggregateRoot } from '../../../../Shared/Domain/AggregateRoot.js';
import { FullnameSameAsOldException } from "../Exceptions/FullnameSameAsOld.exception.js";
import { FullNameChangedEvent } from "../Events/FullnameChange.event.js";
import { InvalidCurrentPasswordException } from "../Exceptions/InvalidCurrentPassword.exception.js";
import { PasswordSameAsOldException } from "../Exceptions/PasswordSameAsOld.exception.js";
import { PasswordChangedEvent } from "../Events/PasswordChange.event.js";
import { EmailSameAsOldException } from "../Exceptions/EmailSameAsOld.exception.js";
import { EmailChangedEvent } from "../Events/EmailChange.event.js";
import { PhoneNumberSameAsOldException } from "../Exceptions/PhoneNumberSameAsOld.exception.js";
import { PhoneNumberChangedEvent } from "../Events/PhoneNumberChange.event.js";
import { RoleSameAsOldException } from "../Exceptions/RoleSameAsOld.exception.js";
import { InsufficientPermissionsException } from "../Exceptions/InsufficientPermissions.exception.js";
import { CannotChangeOwnRoleException } from "../Exceptions/CannotChangeOwnRole.exception.js";
import { RoleChangedEvent } from "../Events/RoleChange.event.js";
import { CannotBlockYourselfException } from "../Exceptions/CannotBlockYourself.exception.js";
import { UserSoftDeletedEvent } from "../Events/UserSoftDelete.event.js";
import { UserCannotBeModifiedException } from "../Exceptions/UserCannotBeModified.exception.js";
import { UserNotDeletedException } from "../Exceptions/UserNotDelete.exception.js";
import { UserRestoredEvent } from "../Events/UserRestore.event.js";
import { UserRegisteredEvent } from "../Events/UserRegistered.event.js";
import { AssignCredentialsException } from "../Exceptions/AssignCredentials.exception.js";
import { CustomerLevel } from "../Enums/CustomerLevel.enum.js";
import { SellerLevel } from "../Enums/SellerLevel.enum.js";
import { AdminLevel } from "../Enums/AdminLevel.enum.js";
import { DeveloperLevel } from "../Enums/DeveloperLevel.enum.js";
import { InvalidSubRoleException, SubRoleErrorReason } from "../Exceptions/InvalidSubLevelRole.exception.js";
import { CustomerRoleLevelChangedEvent } from "../Events/CustomerRoleLevelChange.event.js";
import { SellerRoleLevelChangedEvent } from "../Events/SellerRoleLevelChange.event.js";
import { AdminRoleLevelChangedEvent } from "../Events/AdminRoleLevelChange.event.js";
import { InvalidRoleTransitionException } from "../Exceptions/InvalidRoleTransition.exception.js";
import { UserStatusChangedEvent } from "../Events/UserStatusChanged.event.js";



export class UserTemp extends AggregateRoot {

    private constructor(
        private id: UserId,
        private username: Username | null,
        private fullname: Fullname,
        private email: Email | null,
        private password: Password | null,
        private phoneNumber: Phonenumber | null,
        private role: RoleVO,
        private status: StatusVO,
        private customerLevel: CustomerLevel | null,
        private sellerLevel: SellerLevel | null,
        private adminLevel: AdminLevel | null,
        private developerLevel: DeveloperLevel | null,
        private createdAt: Date,
        private updatedAt: Date

    ) {
        super()
    }
    static async create(props: CreateUserProps): Promise<UserTemp> {
        const role = props.role ?? UserRole.CUSTOMER;
        let customerLevel: CustomerLevel | null = null;
        let sellerLevel: SellerLevel | null = null;
        let adminLevel: AdminLevel | null = null;
        let developerLevel: DeveloperLevel | null = null;

        if ([UserRole.CUSTOMER, UserRole.SELLER, UserRole.ADMIN, UserRole.SUPPORT].includes(role)) {
            customerLevel = CustomerLevel.NEW;
        }
        if ([UserRole.SELLER, UserRole.ADMIN].includes(role)) sellerLevel = SellerLevel.NEW;
        if (role === UserRole.ADMIN) adminLevel = AdminLevel.TRAINEE;
        if (role === UserRole.DEVELOPER) developerLevel = DeveloperLevel.DEBUGGER;
        const user = new UserTemp(
            UserId.generate(),
            props.username ? Username.create(props.username) : null,
            Fullname.create(props.fullname),
            props.email ? Email.create(props.email) : null,
            props.password ? await Password.create(props.password) : null,
            props.phonenumber ? Phonenumber.create(props.phonenumber) : null,
            RoleVO.create(role),
            StatusVO.create(props.status ?? UserStatus.PENDING),
            props.customerLevel ?? customerLevel,
            props.sellerLevel ?? sellerLevel,
            props.adminLevel ?? adminLevel,
            props.developerLevel ?? developerLevel,
            new Date(),
            new Date()
        );

        user.addEvent(new UserRegisteredEvent(
            user.getId().toString(),
            user.getUsername()?.getValue() ?? null,
            user.getEmail()?.getValue() ?? null,
            user.getPhonenumber()?.getValue() ?? null
        ));

        return user;
    }
    async assignCredentials(username: string, password: string): Promise<void> {
        if (this.username !== null || this.password !== null) {
            throw new AssignCredentialsException();
        }
        this.username = Username.create(username);
        this.password = await Password.create(password);

        this.touch();
    }

    clearCredentials(): void {
        this.username = null;
        this.password = null;
        this.touch();
    }

    async setInitialPassword(newPlainPassword: string): Promise<void> {
        this.ensureCanBeModified();
        if (![UserRole.USER, UserRole.CUSTOMER].includes(this.role.getValue())) {
            throw new InvalidRoleTransitionException('Only USER and CUSTOMER accounts can set an initial password through self-service.');
        }
        if (this.password) throw new InvalidRoleTransitionException('This account already has a password.');
        this.password = await Password.create(newPlainPassword);
        this.touch();
        this.addEvent(new PasswordChangedEvent(this.id.getValue()));
    }

    removePassword(): void {
        this.ensureCanBeModified();
        if (![UserRole.USER, UserRole.CUSTOMER].includes(this.role.getValue())) {
            throw new InvalidRoleTransitionException('Password revocation is limited to USER and CUSTOMER accounts.');
        }
        if (!this.password) throw new InvalidRoleTransitionException('This account does not have a password.');
        // Keep username/password credentials paired; passwordless OTP login uses email or phone.
        this.username = null;
        this.password = null;
        this.touch();
        this.addEvent(new PasswordChangedEvent(this.id.getValue()));
    }
    private touch() {
        this.updatedAt = new Date()
    }
    private ensureCanBeModified(): void {
        if (!this.status.canBeModified()) {
            throw new UserCannotBeModifiedException(this.status.getValue());
        }
    }
    private ensureCanBeModifiedUPE(): void {
        if (!this.role.canBeModifiedUPE()) {
            throw new UserCannotBeModifiedException(this.role.getValue());
        }
    }

    // Enforce the administrator hierarchy for every operation that targets another account.
    private ensureActorCanManageThis(actor: UserTemp): void {
        if (!actor.role.canManageUsers()) {
            throw new InsufficientPermissionsException();
        }

        const actorRole = actor.role.getValue();
        const targetRole = this.role.getValue();

        if (targetRole === UserRole.DEVELOPER && actorRole !== UserRole.DEVELOPER) {
            throw new InsufficientPermissionsException();
        }

        if (targetRole !== UserRole.ADMIN || actorRole === UserRole.DEVELOPER) {
            return;
        }

        if (actorRole !== UserRole.ADMIN) {
            throw new InsufficientPermissionsException();
        }

        const actorLevel = actor.adminLevel;
        const targetLevel = this.adminLevel;
        if (!actorLevel || !targetLevel) {
            throw new InsufficientPermissionsException();
        }

        if (actorLevel === AdminLevel.OWNER) {
            if (targetLevel === AdminLevel.OWNER) {
                throw new InsufficientPermissionsException();
            }
            return;
        }

        const levels = Object.values(AdminLevel);
        const actorIndex = levels.indexOf(actorLevel);
        const targetIndex = levels.indexOf(targetLevel);
        if (actorIndex <= targetIndex) {
            throw new InsufficientPermissionsException();
        }
    }
    //username

    changeUsername(newUsername: string): void {
        this.ensureCanBeModified();
        this.ensureCanBeModifiedUPE();

        const usernameVO = Username.create(newUsername);
        const oldUsername = this.username?.getValue() ?? null;
        if (this.username && this.username.equals(usernameVO)) {
            throw new UsernameSameAsOldException();
        }
        this.username = usernameVO;
        this.touch();

        this.addEvent(new UsernameChangedEvent(this.id.toString(), oldUsername, newUsername));
    }
    private isSelf(other: UserTemp): boolean {
        return this.id.equals(other.id);
    }
    //fullname
    changeFullName(newFullName: string): void {
        this.ensureCanBeModified()
        const fullNameVO = Fullname.create(newFullName);

        if (this.fullname.equals(fullNameVO)) {
            throw new FullnameSameAsOldException();
        }

        const oldFullName = this.fullname.getValue();
        this.fullname = fullNameVO;
        this.updatedAt = new Date();

        this.addEvent(new FullNameChangedEvent(this.id.getValue(), oldFullName, newFullName,));
    }
    //password
    async changePassword(currentPlainPassword: string, newPlainPassword: string,): Promise<void> {
        this.ensureCanBeModified()
        this.ensureCanBeModifiedUPE()
        const newPasswordVO = await Password.create(newPlainPassword);
        if (this.password) {
            const isCurrentValid = await this.password.compare(currentPlainPassword);
            if (!isCurrentValid) {
                throw new InvalidCurrentPasswordException();
            }
            if (this.password.equals(newPasswordVO)) {
                throw new PasswordSameAsOldException();
            }
            this.password = newPasswordVO;
            this.updatedAt = new Date();
            this.addEvent(new PasswordChangedEvent(this.id.getValue()));
        }
        else {
            this.password = newPasswordVO;
            this.updatedAt = new Date();
            this.addEvent(new PasswordChangedEvent(this.id.getValue()));
        }
    }
    //email
    changeEmail(newEmail: string): void {
        this.ensureCanBeModified()
        this.ensureCanBeModifiedUPE()
        const emailVO = Email.create(newEmail);
        if (this.email) {
            if (this.email.equals(emailVO)) {
                throw new EmailSameAsOldException();
            }
            const oldEmail = this.email.getValue();
            this.email = emailVO;
            this.updatedAt = new Date();
            this.addEvent(new EmailChangedEvent(this.id.getValue(), oldEmail, emailVO.getValue()));
        } else {
            this.email = emailVO;
            this.updatedAt = new Date();
            this.addEvent(new EmailChangedEvent(this.id.getValue(), null, emailVO.getValue()));
        }
    }
    // Complete OTP-authenticated USER registration as a CUSTOMER.
    completeCustomerRegistration(fullName: string, email?: string | null): void {
        this.ensureCanBeModified();
        if (this.role.getValue() !== UserRole.USER) {
            throw new InvalidSubRoleException(SubRoleErrorReason.NOT_CUSTOMER);
        }
        if (!this.phoneNumber?.getValue()) {
            throw new InvalidSubRoleException(SubRoleErrorReason.NOT_CUSTOMER);
        }
        const oldRole = this.role.getValue();
        this.changeFullName(fullName);
        if (email && this.email?.getValue() !== email) this.changeEmail(email);
        this.role = RoleVO.create(UserRole.CUSTOMER);
        this.customerLevel = CustomerLevel.NEW;
        this.touch();
        this.addEvent(new RoleChangedEvent(this.id.getValue(), oldRole, UserRole.CUSTOMER));
    }

    //Phone number
    changePhoneNumber(newPhone: string): void {
        this.ensureCanBeModified()
        const phoneVO = Phonenumber.create(newPhone);

        if (this.phoneNumber?.equals(phoneVO)) {
            throw new PhoneNumberSameAsOldException();
        }

        const oldPhone = this.phoneNumber?.getValue() ?? null;
        this.phoneNumber = phoneVO;
        this.updatedAt = new Date();
        this.addEvent(new PhoneNumberChangedEvent(this.id.getValue(), oldPhone, newPhone));
    }
    // Account status changes are centrally authorized and always produce one domain event.
    changeStatus(nextStatus: UserStatus, reason: string | undefined, actor: UserTemp): void {
        const actorRole = actor.role.getValue();
        const currentStatus = this.status.getValue();

        if (!actor.role.canManageAccountStatus()) {
            throw new InsufficientPermissionsException();
        }
        if (this.isSelf(actor)) {
            throw new CannotBlockYourselfException();
        }

        if (nextStatus === UserStatus.BLOCKED || nextStatus === UserStatus.SUSPENDED) {
            if (!reason || !reason.trim()) {
                throw new InvalidRoleTransitionException('STATUS_REASON_REQUIRED');
            }
            if (reason.trim().length > 500) {
                throw new InvalidRoleTransitionException('STATUS_REASON_TOO_LONG');
            }
        }

        if (actorRole === UserRole.BOT) {
            if (currentStatus !== UserStatus.PENDING || nextStatus !== UserStatus.ACTIVE
                || ![UserRole.USER, UserRole.CUSTOMER].includes(this.role.getValue())) {
                throw new InsufficientPermissionsException();
            }
        } else if (actorRole === UserRole.SUPPORT) {
            if (currentStatus !== UserStatus.ACTIVE || nextStatus !== UserStatus.SUSPENDED) {
                throw new InsufficientPermissionsException();
            }
            if ([UserRole.ADMIN, UserRole.DEVELOPER, UserRole.SUPPORT, UserRole.BOT].includes(this.role.getValue())) {
                throw new InsufficientPermissionsException();
            }
        } else if (actorRole === UserRole.ADMIN || actorRole === UserRole.DEVELOPER) {
            this.ensureActorCanManageThis(actor);
        } else {
            throw new InsufficientPermissionsException();
        }

        const previousStatus = currentStatus;
        this.status = this.status.transitionTo(nextStatus);
        this.touch();
        this.addEvent(new UserStatusChangedEvent(
            this.id.toString(),
            actor.id.toString(),
            actorRole,
            previousStatus,
            nextStatus,
            reason?.trim() || null,
        ));
    }

    //status
    activate(activatedBy: UserTemp): void {
        this.changeStatus(UserStatus.ACTIVE, undefined, activatedBy);
    }

    block(reason: string, blockedBy: UserTemp): void {
        this.changeStatus(UserStatus.BLOCKED, reason, blockedBy);
    }

    unblock(unblockedBy: UserTemp): void {
        this.changeStatus(UserStatus.ACTIVE, undefined, unblockedBy);
    }

    suspend(reason: string, suspendedBy: UserTemp): void {
        this.changeStatus(UserStatus.SUSPENDED, reason, suspendedBy);
    }

    upgradeCustomerLevel(newLevel: CustomerLevel, changedBy: UserTemp): void {
        this.ensureCanBeModified();
        if (this.isSelf(changedBy)) {
            throw new InvalidSubRoleException(SubRoleErrorReason.SELF);
        }
        if (!changedBy.role.canManageCustomerSellerLevels()) {
            throw new InsufficientPermissionsException();
        }
        if (this.customerLevel === null) {
            throw new InvalidSubRoleException(SubRoleErrorReason.NOT_CUSTOMER);
        }
        const oldLevel = this.customerLevel;
        if (oldLevel === newLevel) {
            throw new InvalidSubRoleException(SubRoleErrorReason.NOT_CUSTOMER);
        }
        this.customerLevel = newLevel;
        this.touch();
        this.addEvent(new CustomerRoleLevelChangedEvent(this.id.getValue(), oldLevel, newLevel));
    }

    // upgrade seller level
    upgradeSellerLevel(newLevel: SellerLevel, upgradedBy: UserTemp): void {
        this.ensureCanBeModified();
        if (this.isSelf(upgradedBy)) {
            throw new InvalidSubRoleException(SubRoleErrorReason.SELF);
        }
        if (!upgradedBy.role.canManageCustomerSellerLevels()) throw new InsufficientPermissionsException();
        if (this.sellerLevel === null) throw new InvalidSubRoleException(SubRoleErrorReason.NOT_SELLER);

        const oldLevel = this.sellerLevel;
        if (oldLevel === newLevel) throw new InvalidSubRoleException(SubRoleErrorReason.NOT_SELLER);
        this.sellerLevel = newLevel;
        this.touch();
        this.addEvent(new SellerRoleLevelChangedEvent(this.id.getValue(), oldLevel, newLevel))
    }

    // change admin level
    changeAdminLevel(newLevel: AdminLevel, changedBy: UserTemp): void {
        this.ensureCanBeModified();
        if (!changedBy.role.isAdmin()) throw new InsufficientPermissionsException();
        if (!this.role.isAdmin()) throw new InvalidSubRoleException(SubRoleErrorReason.NOT_ADMIN);
        if (this.id.equals(changedBy.id)) throw new InvalidSubRoleException(SubRoleErrorReason.SELF);
        const targetBaseRole = this.role.getValue();
        const changerBaseRole = changedBy.role.getValue();

        if (targetBaseRole === UserRole.DEVELOPER && changerBaseRole !== UserRole.DEVELOPER) {
            throw new InsufficientPermissionsException();
        }
        const oldLevel = this.adminLevel;
        if (changerBaseRole === UserRole.DEVELOPER) {
            this.adminLevel = newLevel;
            this.touch();
            this.addEvent(new AdminRoleLevelChangedEvent(this.id.getValue(), oldLevel, newLevel));
            return;
        }

        const changerLevel = changedBy.getAdminLevel();
        if (!changerLevel) throw new InsufficientPermissionsException();

        const levelValues = Object.values(AdminLevel);
        if (changerLevel === AdminLevel.OWNER) {
            if (this.adminLevel === AdminLevel.OWNER) {
                throw new InvalidSubRoleException(SubRoleErrorReason.ADMIN_ACCESS_DEFINED);
            }
            this.adminLevel = newLevel;
            this.touch();
            this.addEvent(new AdminRoleLevelChangedEvent(this.id.getValue(), oldLevel, newLevel));
            return;
        }
        const changerIndex = levelValues.indexOf(changerLevel);
        const targetCurrentIndex = this.adminLevel ? levelValues.indexOf(this.adminLevel) : -1;
        const targetNewIndex = levelValues.indexOf(newLevel);
        if (targetCurrentIndex === -1 || changerIndex <= targetCurrentIndex) {
            throw new InsufficientPermissionsException();
        }
        if (targetNewIndex >= changerIndex) {
            throw new InvalidSubRoleException(SubRoleErrorReason.ADMIN_ACCESS_DEFINED);
        }
        this.adminLevel = newLevel;
        this.touch();
        this.addEvent(new AdminRoleLevelChangedEvent(this.id.getValue(), oldLevel, newLevel));
    }
    //del
    softDelete(deletedBy?: UserTemp): void {
        if (deletedBy && !this.isSelf(deletedBy)) {
            if (!deletedBy.role.canManageUsers()) {
                throw new InsufficientPermissionsException();
            }
        }
        this.status = this.status.transitionTo(UserStatus.DELETED);
        this.updatedAt = new Date();

        this.addEvent(new UserSoftDeletedEvent(
            this.id.getValue(),
            deletedBy?.id.getValue(),
        ));
    }
    //restore
    restore(restoredBy: UserTemp) {
        this.ensureActorCanManageThis(restoredBy);
        if (this.id.equals(restoredBy.id)) {
            throw new CannotBlockYourselfException();
        }

        if (!this.status.isDeleted()) {
            throw new UserNotDeletedException();
        }

        this.status = this.status.transitionTo(UserStatus.ACTIVE);
        this.updatedAt = new Date();

        this.addEvent(new UserRestoredEvent(this.id.getValue()));
    }
    static restore(props: RestoreUserProps): UserTemp {
        const role = RoleVO.create(props.role);
        const baseRole = role.getValue();
        const customerLevel = props.customerLevel
            ?? ([UserRole.CUSTOMER, UserRole.SELLER, UserRole.ADMIN, UserRole.SUPPORT].includes(baseRole)
                ? CustomerLevel.NEW : null);
        const sellerLevel = props.sellerLevel
            ?? ([UserRole.SELLER, UserRole.ADMIN].includes(baseRole) ? SellerLevel.NEW : null);
        const adminLevel = props.adminLevel
            ?? (baseRole === UserRole.ADMIN ? AdminLevel.TRAINEE : null);
        const developerLevel = props.developerLevel
            ?? (baseRole === UserRole.DEVELOPER ? DeveloperLevel.DEBUGGER : null);

        return new UserTemp(
            UserId.createFromPlain(props.id),
            props.username ? Username.create(props.username) : null,
            Fullname.create(props.fullname),
            props.email ? Email.create(props.email) : null,
            props.password ? Password.createFromHash(props.password) : null,
            props.phoneNumber ? Phonenumber.create(props.phoneNumber) : null,
            role,
            StatusVO.create(props.status),
            customerLevel,
            sellerLevel,
            adminLevel,
            developerLevel,
            props.createdAt,
            props.updatedAt
        );
    }
    //role
    promoteRole(newRole: string, changedBy: UserTemp): void {
        const currentRole = this.role.getValue();
        const nextRole = RoleVO.create(newRole).getValue();
        if (![UserRole.USER, UserRole.CUSTOMER].includes(currentRole)
            || ![UserRole.SELLER, UserRole.ADMIN, UserRole.SUPPORT].includes(nextRole)) {
            throw new InvalidRoleTransitionException(
                'Only USER or CUSTOMER accounts can use the promotion flow to become SELLER, ADMIN, or SUPPORT.',
            );
        }
        this.changeRole(newRole, changedBy, true);
    }

    async promoteToSellerFromApprovedApplication(username: string, password: string): Promise<void> {
        this.ensureCanBeModified();
        const currentRole = this.role.getValue();
        if (currentRole === UserRole.SELLER) {
            if (!this.username || !this.password) {
                throw new InvalidRoleTransitionException('Seller activation recovery found incomplete credentials.');
            }
            return;
        }
        if (![UserRole.USER, UserRole.CUSTOMER].includes(currentRole)) {
            throw new InvalidRoleTransitionException('Only USER or CUSTOMER accounts can complete approved Seller activation.');
        }
        if (this.username !== null || this.password !== null) {
            throw new InvalidRoleTransitionException('Seller activation requires a credential review for accounts with existing credentials.');
        }
        await this.assignCredentials(username, password);
        const oldRole = this.role.getValue();
        this.role = RoleVO.create(UserRole.SELLER);
        this.sellerLevel = SellerLevel.NEW;
        this.touch();
        this.addEvent(new RoleChangedEvent(this.id.getValue(), oldRole, UserRole.SELLER));
    }

    changeRole(newRole: string, changedBy: UserTemp, allowCustomerPromotion = false): void {
        this.ensureCanBeModified();
        const roleVO = RoleVO.create(newRole);
        if (this.role.equals(roleVO)) {
            throw new RoleSameAsOldException();
        }
        this.ensureActorCanManageThis(changedBy);
        if (this.id.equals(changedBy.id)) {
            throw new CannotChangeOwnRoleException();
        }

        const actorRole = changedBy.role.getValue();
        const targetRole = this.role.getValue();
        const nextRole = roleVO.getValue();

        if (nextRole === UserRole.USER) {
            throw new InvalidRoleTransitionException('No account can be changed to USER.');
        }
        if (targetRole === UserRole.USER && !allowCustomerPromotion) {
            throw new InvalidRoleTransitionException('USER accounts must complete customer registration or use the promotion flow.');
        }
        if (targetRole === UserRole.CUSTOMER && nextRole !== UserRole.CUSTOMER && !allowCustomerPromotion) {
            throw new InvalidRoleTransitionException('CUSTOMER accounts must use /promote to become SELLER, ADMIN, or SUPPORT.');
        }

        const protectedRoles = [UserRole.ADMIN, UserRole.SUPPORT];

if (actorRole !== UserRole.DEVELOPER) {
    if (protectedRoles.includes(targetRole) || protectedRoles.includes(nextRole)) {
        if (actorRole !== UserRole.ADMIN) {
            throw new InsufficientPermissionsException();
        }
    }
}

// Admin hierarchy applies only to ADMIN accounts.
if (actorRole === UserRole.ADMIN) {
    const actorLevel = changedBy.getAdminLevel();

    if (!actorLevel) {
        throw new InsufficientPermissionsException();
    }

    const levels = Object.values(AdminLevel);
    const actorIndex = levels.indexOf(actorLevel);

    if (targetRole === UserRole.ADMIN) {
        const targetIndex = this.adminLevel
            ? levels.indexOf(this.adminLevel)
            : -1;

        if (targetIndex === -1 || actorIndex <= targetIndex) {
            throw new InsufficientPermissionsException();
        }
    }

    if (nextRole === UserRole.ADMIN) {
        const assignedLevel = this.adminLevel ?? AdminLevel.TRAINEE;
        const assignedIndex = levels.indexOf(assignedLevel);

        if (assignedIndex === -1 || actorIndex <= assignedIndex) {
            throw new InsufficientPermissionsException();
        }
    }
}

        const requiresCredentials = [UserRole.SELLER, UserRole.ADMIN, UserRole.SUPPORT].includes(nextRole);
        if ((this.username === null) !== (this.password === null)) {
            throw new InvalidRoleTransitionException('The target account has incomplete login credentials and must be reviewed.');
        }
        if (requiresCredentials && (!this.username || !this.password)) {
            throw new InvalidRoleTransitionException('A username and password are required for SELLER, ADMIN, and SUPPORT accounts.');
        }

        const oldRole = targetRole;
        if ((nextRole === UserRole.CUSTOMER || nextRole === UserRole.SELLER || nextRole === UserRole.SUPPORT)
            && this.customerLevel === null) this.customerLevel = CustomerLevel.NEW;
        if (nextRole === UserRole.SELLER && this.sellerLevel === null) this.sellerLevel = SellerLevel.NEW;
        if (nextRole === UserRole.ADMIN) {
            if (this.customerLevel === null) this.customerLevel = CustomerLevel.NEW;
            if (this.sellerLevel === null) this.sellerLevel = SellerLevel.NEW;
            if (this.adminLevel === null) this.adminLevel = AdminLevel.TRAINEE;
        }
        if (nextRole === UserRole.DEVELOPER && this.developerLevel === null) this.developerLevel = DeveloperLevel.DEBUGGER;

        this.role = roleVO;
        if (nextRole === UserRole.CUSTOMER) {
            this.username = null;
            this.password = null;
        }
        this.touch();
        this.addEvent(new RoleChangedEvent(this.id.getValue(), oldRole, nextRole));
    }
    //output
    getId(): UserId {
        return this.id
    }
    getUsername(): Username | null {
        return this.username;
    }
    getFullname(): Fullname {
        return this.fullname
    }
    getEmail(): Email | null {
        return this.email
    }
    getPhonenumber(): Phonenumber | null {
        return this.phoneNumber
    }
    getRole(): RoleVO {
        return this.role
    }
    getStatus(): StatusVO {
        return this.status
    }
    getCreatedAt(): Date {
        return this.createdAt
    }
    getPassword(): Password | null {
        return this.password;
    }
    getUpdatedAt(): Date {
        return this.updatedAt
    }
    getCustomerLevel(): CustomerLevel | null {
        return this.customerLevel
    }
    getAdminLevel(): AdminLevel | null {
        return this.adminLevel
    }
    getSellerLevel(): SellerLevel | null {
        return this.sellerLevel
    }
    getDeveloperLevel(): DeveloperLevel | null {
        return this.developerLevel
    }
    canLogin(): boolean {
        return this.status.canLogin();
    }

}

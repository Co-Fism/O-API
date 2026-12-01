import { AdminLevel } from "../Enums/AdminLevel.enum.js";
import { CustomerLevel } from "../Enums/CustomerLevel.enum.js";
import { DeveloperLevel } from "../Enums/DeveloperLevel.enum.js";
import { SellerLevel } from "../Enums/SellerLevel.enum.js";
import { UserRole } from "./../Enums/Role.enum.js";
import { UserStatus } from "./../Enums/Status.enum.js";

interface CreateUserProps {
    fullname: string;
    phonenumber?: string | null;

    email?: string | null | undefined;
    username?: string | null | undefined;
    password?: string | null | undefined;

    role?: UserRole;
    status?: UserStatus;
    customerLevel?: CustomerLevel | undefined;
    sellerLevel?: SellerLevel | undefined;
    adminLevel?: AdminLevel | undefined;
    developerLevel?: DeveloperLevel | undefined | null;
}
interface RestoreUserProps {
    id: string;
    username: string | null;
    fullname: string;
    email: string | null;
    password: string | null;
    phoneNumber: string | null;
    role: UserRole;
    status: UserStatus;
    customerLevel: CustomerLevel | null;
    sellerLevel: SellerLevel | null;
    adminLevel: AdminLevel | null;
    developerLevel: DeveloperLevel | null;
    createdAt: Date;
    updatedAt: Date;
}
export { CreateUserProps, RestoreUserProps }
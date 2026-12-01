import { UserTemp } from "../../Domain/Entities/User.entity.js";
import { UserResponseDto } from "../../Application/Dtos/UserResponse.dto.js";
import { UserDocument } from "../Schemas/User.schema.js";

// application
class UserResponseMapper {
    // response
    static toResponse(user: UserTemp): UserResponseDto {
        const dto = new UserResponseDto();
        dto.id = user.getId().toString();
        dto.fullName = user.getFullname().getValue();
        dto.username = user.getUsername()?.getValue() ?? null;
        dto.email = user.getEmail()?.getValue() ?? null;
        dto.phoneNumber = user.getPhonenumber()?.getValue() ?? null;
        dto.role = user.getRole().getValue();
        dto.status = user.getStatus().getValue();
        const role = user.getRole().getValue();
        if ([ 'CUSTOMER', 'SELLER', 'ADMIN', 'SUPPORT' ].includes(role) && user.getCustomerLevel()) {
            dto.customerLevel = user.getCustomerLevel()!;
        }
        if ([ 'SELLER', 'ADMIN' ].includes(role) && user.getSellerLevel()) {
            dto.sellerLevel = user.getSellerLevel()!;
        }
        if (role === 'ADMIN' && user.getAdminLevel()) {
            dto.adminLevel = user.getAdminLevel()!;
        }
        if (role === 'DEVELOPER' && user.getDeveloperLevel()) {
            dto.developerLevel = user.getDeveloperLevel()!;
        }

        dto.createdAt = user.getCreatedAt();
        dto.updatedAt = user.getUpdatedAt();
        return dto;
    }

    // list
    static toResponseList(users: UserTemp[]): UserResponseDto[] {
        return users.map((user) => UserResponseMapper.toResponse(user));
    }
}

// infrastructure
class UserInfrastructureMapper {
    // domain
    static toDomain(doc: UserDocument): UserTemp {
        return UserTemp.restore({
            id: doc._id.toString(),
            fullname: doc.fullName,
            username: doc.username ?? null,
            email: doc.email ?? null,
            password: doc.password ?? null,
            phoneNumber: doc.phoneNumber ?? null,
            role: doc.role,
            status: doc.status,
            customerLevel: doc.customerLevel ?? null,
            sellerLevel: doc.sellerLevel ?? null,
            adminLevel: doc.adminLevel ?? null,
            developerLevel: doc.developerLevel ?? null,
            createdAt: doc.createdAt || new Date(),
            updatedAt: doc.updatedAt
        });
    }

    // persistence
    static toPersistence(user: UserTemp): any {
        const data: any = {
            _id: user.getId().getValue(),
            fullName: user.getFullname().getValue(),
            username: user.getUsername()?.getValue() ?? null,
            email: user.getEmail()?.getValue() ?? null,
            password: user.getPassword()?.getValue() ?? null,
            phoneNumber: user.getPhonenumber()?.getValue() ?? null,
            role: user.getRole().getValue(),
            status: user.getStatus().getValue(),
            customerLevel: user.getCustomerLevel(),
            sellerLevel: user.getSellerLevel(),   
            adminLevel: user.getAdminLevel(),
            developerLevel: user.getDeveloperLevel(),
            createdAt: user.getCreatedAt(),
            updatedAt: user.getUpdatedAt(),
        };
        const username = user.getUsername()?.getValue();
        if (username) data.username = username;

        const email = user.getEmail()?.getValue();
        if (email) data.email = email;

        const password = user.getPassword()?.getValue();
        if (password) data.password = password;
        return data;
    }
}

export { UserInfrastructureMapper, UserResponseMapper }
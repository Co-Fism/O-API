import { OrderStatus } from "../Enums/OrderStatus.enum.js";
import { OrderItem } from "../ValueObjects/OrderItem.vo.js";

export interface OrderIdentitySnapshot {
    readonly fullName: string;
    readonly phone: string;
    readonly sameAsBuyer?: boolean;
}

/** Persisted on Order at checkout; it must never be resolved from Address again. */
export interface ShippingAddressSnapshot {
    readonly province: string | null;
    readonly city: string | null;
    readonly street: string | null;
    readonly postalCode: string | null;
    readonly receiverName: string;
    readonly receiverPhone: string;
    readonly countryCode?: string;
    readonly district?: string | null;
    readonly region?: string | null;
    readonly addressLine?: string;
    readonly alley?: string | null;
    readonly plaque?: string | null;
    readonly unit?: string | null;
    readonly buildingName?: string | null;
    readonly deliveryInstructions?: string | null;
    readonly buyer?: OrderIdentitySnapshot;
    readonly recipient?: OrderIdentitySnapshot;
}

export interface CompleteShippingAddressSnapshot extends ShippingAddressSnapshot {
    readonly countryCode: string;
    readonly addressLine: string;
    readonly buyer: OrderIdentitySnapshot;
    readonly recipient: OrderIdentitySnapshot;
}

export interface CreateOrderProps {
    userId: string;
    items: OrderItem[];
    totalPrice: number;
    addressId: string;
    shippingAddress: CompleteShippingAddressSnapshot;
}

export interface RestoreOrderProps {
    id: string;
    userId: string;
    items: OrderItem[];
    totalPrice: number;
    addressId: string;
    shippingAddress: ShippingAddressSnapshot;
    status: OrderStatus;
    paymentAuthority: string | null;
    createdAt: Date;
    updatedAt?: Date;
}

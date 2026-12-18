import { OrderDocument } from '../Schemas/Order.schema.js';
import { Order } from '../../Domain/Entities/Order.entity.js';
import { OrderStatus } from '../../Domain/Enums/OrderStatus.enum.js';
import { OrderItem } from '../../Domain/ValueObjects/OrderItem.vo.js';
import type { ShippingAddressSnapshot } from '../../Domain/Entities/Order.props.js';

class OrderInfrastructureMapper {
    static toDomain(doc: OrderDocument): Order {
        const source = doc.shippingAddress;
        const shippingAddress: ShippingAddressSnapshot = {
            province: source.province ?? null,
            city: source.city ?? null,
            street: source.street ?? null,
            postalCode: source.postalCode ?? null,
            receiverName: source.receiverName,
            receiverPhone: source.receiverPhone,
            ...(source.countryCode !== undefined ? { countryCode: source.countryCode } : {}),
            ...(source.district !== undefined ? { district: source.district } : {}),
            ...(source.region !== undefined ? { region: source.region } : {}),
            ...(source.addressLine !== undefined ? { addressLine: source.addressLine } : {}),
            ...(source.alley !== undefined ? { alley: source.alley } : {}),
            ...(source.plaque !== undefined ? { plaque: source.plaque } : {}),
            ...(source.unit !== undefined ? { unit: source.unit } : {}),
            ...(source.buildingName !== undefined ? { buildingName: source.buildingName } : {}),
            ...(source.deliveryInstructions !== undefined ? { deliveryInstructions: source.deliveryInstructions } : {}),
            ...(source.buyer ? {
                buyer: {
                    fullName: source.buyer.fullName,
                    phone: source.buyer.phone,
                    ...(source.buyer.sameAsBuyer !== undefined ? { sameAsBuyer: source.buyer.sameAsBuyer } : {}),
                },
            } : {}),
            ...(source.recipient ? {
                recipient: {
                    fullName: source.recipient.fullName,
                    phone: source.recipient.phone,
                    ...(source.recipient.sameAsBuyer !== undefined ? { sameAsBuyer: source.recipient.sameAsBuyer } : {}),
                },
            } : {}),
        };

        return Order.restore({
            id: doc._id.toString(),
            userId: doc.userId,
            items: doc.items.map(item => OrderItem.create(item.productId, item.title, item.price, item.quantity)),
            totalPrice: doc.totalPrice,
            addressId: doc.addressId,
            shippingAddress,
            status: doc.status as OrderStatus,
            paymentAuthority: doc.paymentAuthority,
            createdAt: doc.createdAt || new Date(),
            updatedAt: doc.updatedAt || new Date(),
        });
    }

    static toPersistence(order: Order): any {
        return {
            userId: order.getUserId(),
            items: order.getItems().map(item => ({
                productId: item.productId,
                title: item.title,
                price: item.price,
                quantity: item.quantity,
            })),
            totalPrice: order.getTotalPrice(),
            addressId: order.getAddressId(),
            shippingAddress: order.getShippingAddress(),
            status: order.getStatus(),
            paymentAuthority: order.getPaymentAuthority(),
        };
    }
}
export { OrderInfrastructureMapper };

import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';

import { IOrderRepository } from '../../Domain/Repositories/Order.repository.interface.js';
import { IProductRepository } from '../../../Product/Domain/Repositories/Product.repository.interface.js';
import { ICartRepository } from '../../../Cart/Domain/Repositories/Cart.repository.interface.js';
import { IUserRepository } from '../../../User/Domain/Repositories/User.repository.interface.js';

import { Order } from '../../Domain/Entities/Order.entity.js';
import { OrderItem } from '../../Domain/ValueObjects/OrderItem.vo.js';
import { OrderStatus } from '../../Domain/Enums/OrderStatus.enum.js';
import { ProductId } from '../../../Product/Domain/ValueObjects/ProductId.vo.js';
import { UserId } from '../../../User/Domain/ValueObjects/UserId.vo.js';

import { PaymentGateway } from '../../../Payment/Domain/Enums/PaymentGateway.enum.js';
import { PaymentService } from '../../../Payment/Application/Services/Payment.service.js';
import { PaymentSucceededEvent } from '../../../Payment/Domain/Events/PaymentSucceeded.event.js';
import { ProductReduceStock } from '../../../Product/Domain/Enums/ProductReduceStock.enum.js';
import { OrderStatusChangedEvent } from '../../Domain/Events/OrderStatusChanged.event.js';
import { OrderPaidEvent } from '../../Domain/Events/OrderPaid.event.js';
import type { AddressAggregateRepositoryPort } from '../../../Address/Application/Ports/AddressAggregateRepository.port.js';
import type { AddressUnitOfWorkPort } from '../../../Address/Application/Ports/AddressUnitOfWork.port.js';
import { CheckoutDto } from '../Dtos/Checkout.dto.js';
import { IWalletRepository } from '../../../Wallet/Domain/Repositories/Wallet.repository.interface.js';
import { StructuredLogService } from '../../../../Shared/Monitoring/StructuredLog.service.js';

@Injectable()
class OrderService {
    constructor(
        @Inject('IOrderRepository')
        private readonly orderRepository: IOrderRepository,
        @Inject('IProductRepository')
        private readonly productRepository: IProductRepository,
        @Inject('ICartRepository')
        private readonly cartRepository: ICartRepository,
        @Inject('IUserRepository')
        private readonly userRepository: IUserRepository,
        @Inject('AddressAggregateRepositoryPort')
        private readonly addressRepository: AddressAggregateRepositoryPort,
        @Inject('AddressUnitOfWorkPort')
        private readonly addressUnitOfWork: AddressUnitOfWorkPort,
        @Inject('IWalletRepository')
        private readonly walletRepository: IWalletRepository,
        private readonly paymentService: PaymentService,
        private readonly eventEmitter: EventEmitter2,
        private readonly structuredLogs: StructuredLogService,
    ) { }

    // Checkout resolves the current owned Address aggregate, then copies a complete
    // immutable shipping snapshot into Order. Orders never read Address after creation.
    async checkout(userId: string, dto: CheckoutDto): Promise<Order> {
        const user = await this.userRepository.findById(UserId.createFromPlain(userId));
        if (!user || !user.getRole().canPurchase()) {
            throw new ForbiddenException('Only registered customers and authorized purchasing roles can place orders.');
        }

        const address = await this.addressUnitOfWork.execute(session =>
            this.addressRepository.findById(dto.addressId, userId, session),
        );
        if (!address || address.isDeleted()) {
            throw new NotFoundException('Address not found.');
        }

        const location = address.getLocation();
        const details = address.getDetails();
        const buyer = address.getBuyer();
        const recipient = address.getRecipient();
        const postalCode = address.getPostalCode() ?? null;
        const shippingAddress = Object.freeze({
            countryCode: location.getCountryCode(),
            province: location.getProvince().name,
            city: location.getCity().name,
            district: location.getDistrict()?.name ?? null,
            region: location.getRegion()?.name ?? null,
            addressLine: details.getAddressLine(),
            street: details.getStreet() ?? null,
            alley: details.getAlley() ?? null,
            plaque: details.getPlaque() ?? null,
            unit: details.getUnit() ?? null,
            buildingName: details.getBuildingName() ?? null,
            deliveryInstructions: details.getDeliveryInstructions() ?? null,
            postalCode,
            buyer: Object.freeze({ fullName: buyer.getFullName(), phone: buyer.getPhone() }),
            recipient: Object.freeze({
                fullName: recipient.getFullName(),
                phone: recipient.getPhone(),
                sameAsBuyer: recipient.isBuyer(),
            }),
            // Retain legacy display fields for existing Order consumers while
            // persisting the full country-neutral snapshot alongside them.
            receiverName: recipient.getFullName(),
            receiverPhone: recipient.getPhone(),
        });

        const cart = await this.cartRepository.findByUserId(userId);
        if (!cart || cart.getItems().length === 0) {
            throw new BadRequestException('Cart is Empty.');
        }

        const orderItems: OrderItem[] = [];
        for (const cartItem of cart.getItems()) {
            const product = await this.productRepository.findById(ProductId.createFromPlain(cartItem.productId));

            if (!product) {
                throw new BadRequestException(`Product with this id ${cartItem.productId} not found.`);
            }

            if (!product.isAvailableForPurchase()) {
                throw new BadRequestException(`Product "${product.getTitle().getValue()}" not Available for Purchase.`);
            }

            if (product.getStock().getValue() < cartItem.getQuantity()) {
                throw new BadRequestException(`The stock for "${product.getTitle().getValue()}" product is insufficient.`);
            }
            orderItems.push(OrderItem.create(
                cartItem.productId,
                product.getTitle().getValue(),
                product.getPrice().getValue(),
                cartItem.getQuantity()
            ));
        }
        const order = Order.create({
            userId,
            items: orderItems,
            totalPrice: orderItems.reduce((sum, item) => sum + item.getTotalPrice(), 0),
            addressId: address.getId(),
            shippingAddress,
        });
        await this.orderRepository.save(order);
        void this.structuredLogs.record('business', 'info', 'order.created', {
            itemCount: orderItems.length,
        }, 'Order created');
        cart.clearCart();
        await this.cartRepository.save(cart);

        return order;
    }

    // pay
    async payOrder(orderId: string, userId: string): Promise<{ redirectUrl: string }> {
        const order = await this.orderRepository.findById(orderId);

        if (!order) throw new NotFoundException('order not found.');
        if (order.getUserId() !== userId) throw new ForbiddenException('You do not have access to this order.');
        if (order.getStatus() !== OrderStatus.PENDING) {
            throw new BadRequestException('This order is not in a status that allows for payment.');
        }
        const paymentResult = await this.paymentService.initiatePayment({
            amount: order.getTotalPrice(),
            gateway: PaymentGateway.ZARINPAL,
            orderId: order.getStringId(),
        });
        order.setPaymentAuthority(paymentResult.authority);
        await this.orderRepository.save(order);

        return { redirectUrl: paymentResult.redirectUrl };
    }

    async payWithWallet(orderId: string, userId: string): Promise<{ message: string }> {
        const order = await this.orderRepository.findById(orderId);
        if (!order) throw new NotFoundException('Order not found.');
        if (order.getUserId() !== userId) throw new ForbiddenException('Access denied.');
        if (order.getStatus() !== OrderStatus.PENDING) {
            throw new BadRequestException('This order is not in a payable status.');
        }
        const wallet = await this.walletRepository.findByUserId(userId);
        if (!wallet) throw new NotFoundException('Wallet not found.');
        if (wallet.getBalance() < order.getTotalPrice()) {
            throw new BadRequestException('Insufficient wallet balance.');
        }
        wallet.withdraw(order.getTotalPrice());
        await this.walletRepository.save(wallet);
        order.markAsPaid();
        await this.orderRepository.save(order);
        void this.structuredLogs.record('business', 'info', 'order.paid', {
            paymentMethod: 'wallet',
        }, 'Order paid');

        for (const item of order.getItems()) {
            const product = await this.productRepository.findById(ProductId.createFromPlain(item.productId));
            if (product) {
                product.reduceStock(item.quantity, ProductReduceStock.PURCHASE);
                await this.productRepository.save(product);
            }
        }

        const user = await this.userRepository.findById(UserId.createFromPlain(userId));
        this.eventEmitter.emit(
            'OrderPaidEvent',
            new OrderPaidEvent(
                order.getStringId(),
                'WALLET_PAYMENT',
                order.getTotalPrice(),
                user?.getEmail()?.getValue() ?? null,
                user?.getPhonenumber()?.getValue() ?? ''
            )
        );

        return { message: 'Payment successful via wallet.' };
    }

    @OnEvent('PaymentSucceededEvent')
    async handlePaymentSucceeded(event: PaymentSucceededEvent): Promise<void> {
        const order = await this.orderRepository.findById(event.orderId);
        if (!order) return;

        order.markAsPaid();
        await this.orderRepository.save(order);

        for (const item of order.getItems()) {
            const product = await this.productRepository.findById(ProductId.createFromPlain(item.productId));
            if (product) {
                product.reduceStock(item.quantity, ProductReduceStock.PURCHASE);
                await this.productRepository.save(product);
            }
        }

        const user = await this.userRepository.findById(UserId.createFromPlain(order.getUserId()));
        this.eventEmitter.emit(
            'OrderPaidEvent',
            new OrderPaidEvent(
                order.getStringId(),
                event.refId,
                order.getTotalPrice(),
                user?.getEmail()?.getValue() ?? null,
                user?.getPhonenumber()?.getValue() ?? ''
            )
        );
    }

    async changeOrderStatus(
        orderId: string,
        newStatus: OrderStatus,
        userRole: string
    ): Promise<Order> {
        if (userRole !== 'ADMIN' && userRole !== 'SELLER') {
            throw new ForbiddenException('You do not have permission to change the order status.');
        }

        const order = await this.orderRepository.findById(orderId);
        if (!order) throw new NotFoundException('Order not found.');

        switch (newStatus) {
            case OrderStatus.PROCESSING:
                order.markAsProcessing();
                break;
            case OrderStatus.SHIPPED:
                order.markAsShipped();
                break;
            case OrderStatus.DELIVERED:
                order.markAsDelivered();
                break;
            case OrderStatus.CANCELED:
                order.cancel();
                break;
            default:
                throw new BadRequestException('The status is invalid.');
        }

        await this.orderRepository.save(order);
        void this.structuredLogs.record('business', 'info', 'order.status_changed', {
            newStatus: order.getStatus(),
        }, 'Order status changed');

        const user = await this.userRepository.findById(UserId.createFromPlain(order.getUserId()));
        this.eventEmitter.emit(
            'OrderStatusChangedEvent',
            new OrderStatusChangedEvent(
                order.getStringId(),
                order.getStatus(),
                user?.getEmail()?.getValue() ?? null,
                user?.getPhonenumber()?.getValue() ?? ''
            )
        );

        return order;
    }

    async getMyOrders(userId: string): Promise<Order[]> {
        return this.orderRepository.findByUserId(userId);
    }
}
export { OrderService }
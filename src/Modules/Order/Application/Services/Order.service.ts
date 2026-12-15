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
import { AddressAggregateApplicationService } from '../../../Address/Application/Services/AddressAggregateApplication.service.js';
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
        @Inject(AddressAggregateApplicationService)
        private readonly addressService: AddressAggregateApplicationService,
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

        // Address owns the lookup transaction and owner-isolation policy.
        // Order depends only on the Address application contract, never its repository.
        const addressLookup = typeof this.addressService.getForCheckout === 'function'
            ? this.addressService.getForCheckout.bind(this.addressService)
            : this.addressService.get.bind(this.addressService);
        const address = await addressLookup(userId, dto.addressId);
        const location = address.location;
        const details = address.details;
        const buyer = address.buyer;
        const recipient = address.recipient;
        const postalCode = address.postalCode;
        const shippingAddress = Object.freeze({
            countryCode: location.countryCode,
            province: location.province.name,
            city: location.city.name,
            district: location.district?.name ?? null,
            region: location.region?.name ?? null,
            addressLine: details.addressLine,
            street: details.street ?? null,
            alley: details.alley ?? null,
            plaque: details.plaque ?? null,
            unit: details.unit ?? null,
            buildingName: details.buildingName ?? null,
            deliveryInstructions: details.deliveryInstructions ?? null,
            postalCode,
            buyer: Object.freeze({ fullName: buyer.fullName, phone: buyer.phone }),
            recipient: Object.freeze({
                fullName: recipient.fullName,
                phone: recipient.phone,
                sameAsBuyer: recipient.sameAsBuyer,
            }),
            // Retain legacy display fields for existing Order consumers while
            // persisting the full country-neutral snapshot alongside them.
            receiverName: recipient.fullName,
            receiverPhone: recipient.phone,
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
            addressId: address.id,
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
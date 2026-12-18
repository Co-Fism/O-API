import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { OrderService } from '../src/Modules/Order/Application/Services/Order.service.ts';
import { Order } from '../src/Modules/Order/Domain/Entities/Order.entity.ts';
import { OrderItem } from '../src/Modules/Order/Domain/ValueObjects/OrderItem.vo.ts';
import { OrderStatus } from '../src/Modules/Order/Domain/Enums/OrderStatus.enum.ts';
import { OrderInfrastructureMapper } from '../src/Modules/Order/Infrastructure/Mappers/Order.mapper.ts';
import { CheckoutDto } from '../src/Modules/Order/Application/Dtos/Checkout.dto.ts';
import { AddressAggregate } from '../src/Modules/Address/Domain/Aggregates/Address.aggregate.ts';
import { AddressLocation } from '../src/Modules/Address/Domain/ValueObjects/AddressLocation.vo.ts';
import { AddressDetails } from '../src/Modules/Address/Domain/ValueObjects/AddressDetails.vo.ts';
import { BuyerIdentity } from '../src/Modules/Address/Domain/ValueObjects/BuyerIdentity.vo.ts';
import { RecipientIdentity } from '../src/Modules/Address/Domain/ValueObjects/RecipientIdentity.vo.ts';

const userId = '65b2f6d2a3c4d5e6f7a8b901';
const productId = '65b2f6d2a3c4d5e6f7a8b902';

function makeAddress(owner = userId) {
  return AddressAggregate.create({
    ownerUserId: owner,
    label: 'Home',
    location: AddressLocation.create({
      countryCode: 'DE',
      province: { id: 'hh', name: 'Hamburg' },
      city: { id: 'hamburg', name: 'Hamburg' },
      district: { name: 'Altona' },
      region: { name: 'North' },
    }),
    details: AddressDetails.create({
      addressLine: 'Example Street 12',
      street: 'Example Street',
      alley: 'Side Lane',
      plaque: '12',
      unit: '4B',
      buildingName: 'Harbor House',
      deliveryInstructions: 'Ring twice',
    }),
    buyer: BuyerIdentity.create({ fullName: 'Buyer Full Name', phone: '+4915112345678' }),
    recipient: RecipientIdentity.create({ fullName: 'Recipient Full Name', phone: '+4915111111111' }),
    isDefault: true,
  });
}

function toAddressResponse(address) {
  const location = address.getLocation();
  const details = address.getDetails();
  const recipient = address.getRecipient();
  return {
    id: address.getId(),
    ownerUserId: address.getOwnerUserId(),
    label: address.getLabel(),
    location: {
      countryCode: location.getCountryCode(),
      province: location.getProvince(),
      city: location.getCity(),
      ...(location.getDistrict() ? { district: location.getDistrict() } : {}),
      ...(location.getRegion() ? { region: location.getRegion() } : {}),
    },
    details: {
      addressLine: details.getAddressLine(),
      ...(details.getStreet() ? { street: details.getStreet() } : {}),
      ...(details.getAlley() ? { alley: details.getAlley() } : {}),
      ...(details.getPlaque() ? { plaque: details.getPlaque() } : {}),
      ...(details.getUnit() ? { unit: details.getUnit() } : {}),
      ...(details.getBuildingName() ? { buildingName: details.getBuildingName() } : {}),
      ...(details.getDeliveryInstructions() ? { deliveryInstructions: details.getDeliveryInstructions() } : {}),
    },
    postalCode: address.getPostalCode() ?? null,
    buyer: { fullName: address.getBuyer().getFullName(), phone: address.getBuyer().getPhone() },
    recipient: {
      fullName: recipient.getFullName(),
      phone: recipient.getPhone(),
      sameAsBuyer: recipient.isBuyer(),
    },
    isDefault: address.getIsDefault(),
    version: address.getVersion(),
    createdAt: address.getCreatedAt().toISOString(),
    updatedAt: address.getUpdatedAt().toISOString(),
  };
}

function createService(address, overrides = {}) {
  const calls = { addressLookup: null, savedOrder: null, cartSaved: false };
  const cartItem = { productId, getQuantity: () => 2 };
  const cart = {
    getItems: () => [cartItem],
    clearCart() { this.cleared = true; },
    cleared: false,
  };
  const product = {
    isAvailableForPurchase: () => true,
    getTitle: () => ({ getValue: () => 'Sample Product' }),
    getStock: () => ({ getValue: () => 10 }),
    getPrice: () => ({ getValue: () => 12.5 }),
  };
  const dependencies = {
    orderRepository: { save: async order => { calls.savedOrder = order; } },
    productRepository: { findById: async () => product, save: async () => {} },
    cartRepository: { findByUserId: async () => cart, save: async () => { calls.cartSaved = true; } },
    userRepository: {
      findById: async () => ({ getRole: () => ({ canPurchase: () => true }) }),
    },
    addressService: {
      get: async (...args) => {
        calls.addressLookup = args;
        if (address.getOwnerUserId() !== args[0] || address.isDeleted()) throw new NotFoundException('Address not found.');
        return toAddressResponse(address);
      },
    },
    walletRepository: {},
    paymentService: {},
    eventEmitter: { emit: () => {} },
    structuredLogs: { record: async () => {} },
  };
  Object.assign(dependencies, overrides);
  const service = new OrderService(
    dependencies.orderRepository,
    dependencies.productRepository,
    dependencies.cartRepository,
    dependencies.userRepository,
    dependencies.addressService,
    dependencies.walletRepository,
    dependencies.paymentService,
    dependencies.eventEmitter,
    dependencies.structuredLogs,
  );
  return { service, calls, cart };
}

test('checkout reads the owned Address aggregate and persists a complete immutable Order snapshot', async () => {
  const address = makeAddress();
  const { service, calls, cart } = createService(address);
  const order = await service.checkout(userId, {
    addressId: address.getId(),
    shippingAddress: 'untrusted client-supplied value must be ignored',
  });

  assert.deepEqual(calls.addressLookup, [userId, address.getId()]);
  assert.equal(order.getAddressId(), address.getId());
  assert.deepEqual(order.getShippingAddress(), {
    countryCode: 'DE',
    province: 'Hamburg',
    city: 'Hamburg',
    district: 'Altona',
    region: 'North',
    addressLine: 'Example Street 12',
    street: 'Example Street',
    alley: 'Side Lane',
    plaque: '12',
    unit: '4B',
    buildingName: 'Harbor House',
    deliveryInstructions: 'Ring twice',
    postalCode: null,
    buyer: { fullName: 'Buyer Full Name', phone: '+4915112345678' },
    recipient: { fullName: 'Recipient Full Name', phone: '+4915111111111', sameAsBuyer: false },
    receiverName: 'Recipient Full Name',
    receiverPhone: '+4915111111111',
  });
  assert.equal(Object.isFrozen(order.getShippingAddress()), true);
  assert.equal(Object.isFrozen(order.getShippingAddress().buyer), true);
  assert.equal(calls.savedOrder, order);
  assert.equal(cart.cleared, true);

  address.update({ label: 'Changed', details: AddressDetails.create({ addressLine: 'Different destination' }) });
  assert.equal(order.getShippingAddress().addressLine, 'Example Street 12');
  assert.equal(order.getShippingAddress().recipient.fullName, 'Recipient Full Name');
});

test('checkout does not expose an address owned by another user', async () => {
  const address = makeAddress('65b2f6d2a3c4d5e6f7a8b999');
  const { service, calls, cart } = createService(address);
  await assert.rejects(
    service.checkout(userId, { addressId: address.getId() }),
    error => error.getStatus?.() === 404,
  );
  assert.deepEqual(calls.addressLookup, [userId, address.getId()]);
  assert.equal(cart.cleared, false);
});

test('checkout rejects a deleted aggregate and does not create an order', async () => {
  const address = makeAddress();
  address.delete();
  const { service, calls } = createService(address);
  await assert.rejects(
    service.checkout(userId, { addressId: address.getId() }),
    error => error.getStatus?.() === 404,
  );
  assert.equal(calls.savedOrder, null);
});

test('checkout DTO accepts canonical AddressIds and rejects transitional UUID identifiers', async () => {
  const valid = plainToInstance(CheckoutDto, { addressId: '65b2f6d2a3c4d5e6f7a8b901' });
  assert.deepEqual(await validate(valid), []);

  const invalid = plainToInstance(CheckoutDto, { addressId: randomUUID() });
  const errors = await validate(invalid);
  assert.ok(errors.some(error => error.property === 'addressId'));
});

test('new Address aggregates expose canonical AddressId values', () => {
  assert.match(makeAddress().getId(), /^[0-9a-f]{24}$/);
});

test('historical Order hydration preserves legacy ObjectId and transitional UUID references without Address lookup', () => {
  const snapshot = {
    province: 'Tehran',
    city: 'Tehran',
    street: 'Legacy Street 1',
    postalCode: '1234567890',
    receiverName: 'Historical Receiver',
    receiverPhone: '+989121234567',
  };
  const references = ['65b2f6d2a3c4d5e6f7a8b901', randomUUID()];

  for (const addressId of references) {
    const order = Order.restore({
      id: '65b2f6d2a3c4d5e6f7a8b903',
      userId,
      items: [OrderItem.create(productId, 'Historical Product', 10, 1)],
      totalPrice: 10,
      addressId,
      shippingAddress: snapshot,
      status: OrderStatus.PENDING,
      paymentAuthority: null,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    assert.equal(order.getAddressId(), addressId);
    assert.deepEqual(order.getShippingAddress(), snapshot);
  }
});

test('Order persistence mapper hydrates historical UUID and ObjectId references without Address resolution', () => {
  const snapshot = {
    province: 'Tehran',
    city: 'Tehran',
    street: 'Historical Street',
    postalCode: '1234567890',
    receiverName: 'Historical Receiver',
    receiverPhone: '+989121234567',
  };
  for (const addressId of ['65b2f6d2a3c4d5e6f7a8b901', randomUUID()]) {
    const order = OrderInfrastructureMapper.toDomain({
      _id: { toString: () => '65b2f6d2a3c4d5e6f7a8b903' },
      userId,
      items: [{ productId, title: 'Historical Product', price: 10, quantity: 1 }],
      totalPrice: 10,
      addressId,
      shippingAddress: snapshot,
      status: OrderStatus.PENDING,
      paymentAuthority: null,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    assert.equal(order.getAddressId(), addressId);
    assert.deepEqual(order.getShippingAddress(), snapshot);
  }
});

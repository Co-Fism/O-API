import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { MasterProduct } from '../src/Modules/EnterpriseProductSystem/MasterProduct/Domain/Entities/MasterProduct.entity.ts';
import { MasterProductStatus } from '../src/Modules/EnterpriseProductSystem/MasterProduct/Domain/Enums/MasterProductStatus.enum.ts';
import { MasterProductCreatorRole } from '../src/Modules/EnterpriseProductSystem/MasterProduct/Domain/Enums/MasterProductCreatorRole.enum.ts';
import { MasterProductIdentifierType } from '../src/Modules/EnterpriseProductSystem/MasterProduct/Domain/Enums/MasterProductIdentifierType.enum.ts';
import { MasterProductCreator } from '../src/Modules/EnterpriseProductSystem/MasterProduct/Domain/ValueObjects/MasterProductCreator.value-object.ts';
import { MasterProductIdentifier } from '../src/Modules/EnterpriseProductSystem/MasterProduct/Domain/ValueObjects/MasterProductIdentifier.value-object.ts';
import { MasterProductTag } from '../src/Modules/EnterpriseProductSystem/MasterProduct/Domain/Entities/MasterProductTag.entity.ts';
import { MasterProductTagSlug } from '../src/Modules/EnterpriseProductSystem/MasterProduct/Domain/ValueObjects/MasterProductTagSlug.value-object.ts';
import { MasterProductApplicationService } from '../src/Modules/EnterpriseProductSystem/MasterProduct/Application/Services/MasterProduct.application.service.ts';
import { UserRole } from '../src/Modules/User/Domain/Enums/Role.enum.ts';
import { AdminLevel } from '../src/Modules/User/Domain/Enums/AdminLevel.enum.ts';
import { SellerRepository } from '../src/Modules/EnterpriseProductSystem/Seller/Infrastructure/Repositories/Seller.repository.impl.ts';
import { SellerApplicationService } from '../src/Modules/EnterpriseProductSystem/Seller/Application/Services/Seller.application.service.ts';

const creator = { actorId: 'admin-1', role: MasterProductCreatorRole.ADMIN };
const base = {
    title: '  Galaxy S25  ',
    description: '  Canonical product  ',
    categoryId: 'smartphones',
    brand: ' Samsung ',
    model: ' S25 ',
    series: ' Galaxy S ',
    manufacturerPartNumber: ' SM-S931 ',
    identifiers: [
        { type: MasterProductIdentifierType.GTIN, value: '0123456789012', issuer: 'GS1' },
        { type: MasterProductIdentifierType.MPN, value: 'SM-S931' },
    ],
    createdBy: creator,
};

test('creates a normalized canonical product with optional external identifiers', () => {
    const product = MasterProduct.create(base);
    assert.equal(product.getTitle(), 'Galaxy S25');
    assert.equal(product.getBrand(), 'Samsung');
    assert.equal(product.getModel(), 'S25');
    assert.equal(product.getSeries(), 'Galaxy S');
    assert.equal(product.getManufacturerPartNumber(), 'SM-S931');
    assert.equal(product.getIdentifiers().length, 2);
    assert.equal(product.getStatus(), MasterProductStatus.ACTIVE);
    assert.notEqual(MasterProductStatus.OUT_OF_STOCK, undefined);
});

test('rejects creation by seller and invalid duplicate identifiers', () => {
    assert.throws(() => MasterProduct.create({
        ...base,
        createdBy: { actorId: 'seller-1', role: 'SELLER' },
    }), /MASTER_PRODUCT_FORBIDDEN_CREATOR/);

    assert.throws(() => MasterProduct.create({
        ...base,
        identifiers: [
            { type: 'GTIN', value: 'same' },
            { type: 'GTIN', value: ' SAME ' },
        ],
    }), /MASTER_PRODUCT_DUPLICATE_IDENTIFIER/);
});

test('inventory status is synchronized only from aggregate stock supplied by Products and emits domain events', () => {
    const product = MasterProduct.create(base);
    product.synchronizeInventoryStatus(0);
    assert.equal(product.getStatus(), MasterProductStatus.OUT_OF_STOCK);
    assert.equal(product.getDomainEvents().length, 1);
    assert.equal(product.getDomainEvents()[0].aggregateStock, 0);
    product.clearEvents();
    product.synchronizeInventoryStatus(12);
    assert.equal(product.getStatus(), MasterProductStatus.ACTIVE);
    assert.equal(product.getDomainEvents().length, 1);
    assert.throws(() => product.synchronizeInventoryStatus(-1), /MASTER_PRODUCT_INVALID_AGGREGATE_STOCK/);
});

test('master product lifecycle preserves explicit terminal statuses', () => {
    const product = MasterProduct.create(base);
    product.discontinue();
    assert.equal(product.getStatus(), MasterProductStatus.DISCONTINUED);
    assert.throws(() => product.reactivate(), /MASTER_PRODUCT_REQUIRES_ADMIN_REACTIVATION/);
});

test('marks products expired when their expiration date has passed', () => {
    const product = MasterProduct.create({
        ...base,
        expiresAt: new Date(Date.now() - 60_000),
    });
    assert.equal(product.getStatus(), MasterProductStatus.EXPIRED);
});

test('prevents editing discontinued and archived catalog identities', () => {
    const product = MasterProduct.create(base);
    product.archive();
    assert.throws(() => product.updateDetails({
        title: 'New title',
        description: '',
        categoryId: 'smartphones',
    }), /MASTER_PRODUCT_IMMUTABLE_LIFECYCLE/);
});

test('creator and identifier values are immutable value objects with enum-backed types', () => {
    const product = MasterProduct.create(base);
    assert.ok(product.getCreatedBy() instanceof MasterProductCreator);
    assert.ok(product.getIdentifiers()[0] instanceof MasterProductIdentifier);
    assert.equal(product.getCreatedBy().role, MasterProductCreatorRole.ADMIN);
    assert.equal(product.getIdentifiers()[0].type, MasterProductIdentifierType.GTIN);
    assert.equal(product.getIdentifiers()[0].equals(
        MasterProductIdentifier.create(MasterProductIdentifierType.GTIN, '0123456789012', 'GS1'),
    ), true);
    assert.throws(() => MasterProductCreator.create('', MasterProductCreatorRole.ADMIN), /MASTER_PRODUCT_CREATOR_REQUIRED/);
});

test('normalizes and deduplicates master product tag references', () => {
    const product = MasterProduct.create({
        ...base,
        tagIds: ['65a000000000000000000001', '65a000000000000000000001'],
    });
    assert.deepEqual(product.getTagIds(), ['65a000000000000000000001']);
    assert.throws(() => MasterProduct.create({
        ...base,
        tagIds: ['not-an-object-id'],
    }), /MASTER_PRODUCT_INVALID_TAG/);
});

test('master product tags are domain entities with normalized Unicode slugs', () => {
    const tag = MasterProductTag.create({
        name: '  گوشی هوشمند ',
        group: ' دسته بندی موبایل ',
        createdBy: 'admin-1',
    });
    assert.equal(tag.getSlug(), 'گوشی-هوشمند');
    assert.equal(tag.getGroup(), 'دسته-بندی-موبایل');
    assert.equal(tag.getIsActive(), true);
    assert.equal(MasterProductTagSlug.create('Premium / New').value, 'premium-new');
    tag.update({ isActive: false });
    assert.equal(tag.getIsActive(), false);
});

test('catalog access is granted to every admin level except TRAINEE', async () => {
    const repository = { findById: async () => null };
    const events = { emit: () => true };
    const tags = { assertActiveTagIds: async () => undefined };
    const service = new MasterProductApplicationService(repository, events, tags);
    for (const adminLevel of [AdminLevel.STANDARD, AdminLevel.HIGH_ACCESS, AdminLevel.OWNER]) {
        await assert.rejects(
            service.getById('not-found', { id: 'admin-1', role: UserRole.ADMIN, adminLevel }),
            /Master product not found/,
        );
    }
    await assert.rejects(
        service.getById('not-found', { id: 'trainee-1', role: UserRole.ADMIN, adminLevel: AdminLevel.TRAINEE }),
        /Master Product access requires/,
    );
});

test('seller repository accepts ordinary hexadecimal ObjectIds and escapes public search literals', async () => {
    const validId = '64b000000000000000000021';
    let requestedId;
    let pipeline;
    const model = {
        findById(id) {
            requestedId = id;
            return { exec: async () => null };
        },
        aggregate(value) {
            pipeline = value;
            return { exec: async () => [{ items: [], total: [{ count: 0 }] }] };
        },
    };
    const repository = new SellerRepository(model);
    await repository.findById(validId);
    assert.equal(requestedId, validId, 'valid ObjectIds containing decimal digits must not be rejected');

    await repository.findPublicMany({
        page: 1,
        limit: 10,
        q: 'a.b[foo]+',
        sortBy: 'createdAt',
        sortOrder: 'desc',
    });
    assert.equal(
        pipeline[0].$match.$or[0].name.$regex,
        'a\\.b\\[foo\\]\\+',
        'public seller search must treat regex metacharacters as literal text',
    );
});

test('public seller lookup routes valid hexadecimal ids to the id repository method', async () => {
    const validId = '64b000000000000000000021';
    let lookedUpById = null;
    let lookedUpBySlug = null;
    const repository = {
        async findPublicById(id) { lookedUpById = id; return null; },
        async findPublicBySlug(slug) { lookedUpBySlug = slug; return null; },
    };
    const service = new SellerApplicationService(repository, { emit() {} });
    await assert.rejects(() => service.getPublic(validId), /Seller not found/);
    assert.equal(lookedUpById, validId);
    assert.equal(lookedUpBySlug, null, 'ObjectIds containing digits must not be misclassified as slugs');
});

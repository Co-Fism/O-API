import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSharedEventConsumerInventory } from '../scripts/audit-shared-event-consumers.mjs';

test('shared event inventory correlates literal producers and OnEvent consumers', () => {
  const inventory = buildSharedEventConsumerInventory([
    {
      path: 'producer.ts',
      content: `class Producer {
        publish(event: unknown) {
          this.events.emit('UserRegisteredEvent', event);
          this.events.emitAsync(` + '`' + `OrderPaidEvent` + '`' + `, event);
          this.events.emit(event.constructor.name, event);
        }
      }`,
    },
    {
      path: 'consumer.ts',
      content: `class Consumer {
        @OnEvent('UserRegisteredEvent')
        async handle() {}
      }`,
    },
  ]);

  assert.equal(inventory.eventCount, 2);
  assert.equal(inventory.events.find(event => event.eventName === 'UserRegisteredEvent')?.status, 'CONNECTED');
  assert.equal(inventory.events.find(event => event.eventName === 'OrderPaidEvent')?.status, 'NO_LOCAL_CONSUMER');
  assert.equal(inventory.dynamicEmissions.length, 1);
  assert.equal(inventory.dynamicEmissions[0].expression, 'event.constructor.name');
});

test('shared event inventory does not infer a consumer for dynamic decorators', () => {
  const inventory = buildSharedEventConsumerInventory([{
    path: 'consumer.ts',
    content: `class Consumer {
      @OnEvent(eventName)
      async handle() {}
    }`,
  }]);
  assert.equal(inventory.eventCount, 0);
  assert.equal(inventory.dynamicEmissions[0].method, 'OnEvent');
});

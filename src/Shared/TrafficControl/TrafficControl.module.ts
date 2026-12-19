import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { RedisModule } from '../Redis/Redis.module.js';
import { TrafficControlEngine } from './TrafficControlEngine.service.js';
import { TrafficControlHttpGuard } from './TrafficControlHttp.guard.js';
import { TrafficControlPolicyRegistry } from './TrafficControlPolicyRegistry.service.js';

@Global()
@Module({
  imports: [RedisModule],
  providers: [
    TrafficControlPolicyRegistry,
    TrafficControlEngine,
    TrafficControlHttpGuard,
    { provide: APP_GUARD, useExisting: TrafficControlHttpGuard },
  ],
  exports: [TrafficControlEngine, TrafficControlPolicyRegistry],
})
export class TrafficControlModule {}

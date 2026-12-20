import { Global, Module } from '@nestjs/common';
import { createRedisClient } from '../Redis/RedisConnection.factory.js';
import { TrafficControlEngine } from './TrafficControlEngine.service.js';
import { TrafficControlPolicyRegistry } from './TrafficControlPolicyRegistry.service.js';
import { TrafficControlRedisCounterStore } from './TrafficControlRedisCounterStore.service.js';
import { TrafficControlResourceDiscovery } from './TrafficControlResourceDiscovery.service.js';
import { TrafficControlTelemetry } from './TrafficControlTelemetry.service.js';
import { TRAFFIC_CONTROL_COUNTER_STORE, TRAFFIC_CONTROL_POLICY_SOURCE } from './TrafficControl.types.js';

export const TRAFFIC_CONTROL_REDIS_CLIENT = 'TRAFFIC_CONTROL_REDIS_CLIENT';

@Global()
@Module({
  providers:[
    {provide:TRAFFIC_CONTROL_REDIS_CLIENT,useFactory:()=>createRedisClient({ profile: 'critical' })},
    TrafficControlRedisCounterStore,
    {provide:TRAFFIC_CONTROL_COUNTER_STORE,useExisting:TrafficControlRedisCounterStore},
    TrafficControlResourceDiscovery,
    TrafficControlPolicyRegistry,
    {provide:TRAFFIC_CONTROL_POLICY_SOURCE,useExisting:TrafficControlPolicyRegistry},
    TrafficControlTelemetry,TrafficControlEngine,
  ],
  exports:[TrafficControlEngine,TrafficControlTelemetry,TRAFFIC_CONTROL_REDIS_CLIENT],
})
export class TrafficControlModule {}

import { Global, Module } from '@nestjs/common';
import { Redis } from 'ioredis';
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
    {provide:TRAFFIC_CONTROL_REDIS_CLIENT,useFactory:()=>new Redis({
      host:process.env.REDIS_HOST||'localhost',port:Number.parseInt(process.env.REDIS_PORT||'6379',10),
      enableOfflineQueue:false,maxRetriesPerRequest:1,autoResendUnfulfilledCommands:false,
      connectTimeout:5000,commandTimeout:3000,retryStrategy:(times:number)=>Math.min(times*250,2000),
    })},
    TrafficControlRedisCounterStore,
    {provide:TRAFFIC_CONTROL_COUNTER_STORE,useExisting:TrafficControlRedisCounterStore},
    TrafficControlResourceDiscovery,
    TrafficControlPolicyRegistry,
    {provide:TRAFFIC_CONTROL_POLICY_SOURCE,useExisting:TrafficControlPolicyRegistry},
    TrafficControlTelemetry,TrafficControlEngine,
  ],
  exports:[TrafficControlEngine,TrafficControlTelemetry,TrafficControlPolicyRegistry,TRAFFIC_CONTROL_REDIS_CLIENT],
})
export class TrafficControlModule {}

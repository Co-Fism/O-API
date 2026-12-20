import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { TrafficControlEngine } from './TrafficControlEngine.service.js';
import { TrafficControlTelemetry } from './TrafficControlTelemetry.service.js';
import { TrafficControlUnavailableError, type TrafficControlFailureReason } from './TrafficControl.types.js';
import { normalizeTrafficControlPath } from './TrafficControl.route-policies.js';

const ROUTE_MODULES: Readonly<Record<string, string>> = {
  addresses: 'address',
  address: 'address',
  users: 'user',
  user: 'user',
  sellers: 'seller',
  seller: 'seller',
  auth: 'auth',
  status: 'status',
};

function classifyModule(route: string): string {
  const segments = route.split('/').filter(Boolean).map(segment => segment.toLowerCase());
  if (segments[0] === 'users' &&
      ((segments[1] === 'me' && (segments[2] === 'seller-applications' || segments[2] === 'seller-activation')) ||
       (segments[1] === 'admin' && segments[2] === 'seller-applications'))) {
    return 'seller';
  }
  return segments[0] ? ROUTE_MODULES[segments[0]] ?? 'other' : 'other';
}
function classifyOperation(method: string, route: string): string {
  // POST changes address state here; its semantic operation is update.
  if (method === 'POST' && /^\/addresses\/v2\/[^/]+\/default$/.test(route)) return 'update';
  switch (method) {
    case 'POST': return 'create';
    case 'PUT':
    case 'PATCH': return 'update';
    case 'DELETE': return 'delete';
    default: return 'read';
  }
}
const FAILURE_CODES:Readonly<Record<TrafficControlFailureReason,string>>={
  redis_not_ready:'TRAFFIC_CONTROL_REDIS_NOT_READY',
  redis_command_failed:'TRAFFIC_CONTROL_REDIS_COMMAND_FAILED',
  redis_connection_lost:'TRAFFIC_CONTROL_REDIS_CONNECTION_LOST',
  redis_invalid_response:'TRAFFIC_CONTROL_REDIS_INVALID_RESPONSE',
  policy_missing:'TRAFFIC_CONTROL_POLICY_UNAVAILABLE',
  actor_identity_missing:'TRAFFIC_CONTROL_ACTOR_IDENTITY_MISSING',
  unexpected:'TRAFFIC_CONTROL_INTERNAL_ERROR',
};
function sendUnavailable(response:Response,reason:TrafficControlFailureReason):void{
  if(response.headersSent)return;
  response.setHeader('Cache-Control','no-store');
  response.status(503).json({statusCode:503,code:FAILURE_CODES[reason],message:'Request admission is temporarily unavailable.'});
}
export function createTrafficControlAdmissionMiddleware(engine:TrafficControlEngine,telemetry:TrafficControlTelemetry,onRejected?:()=>void):RequestHandler{
  return(request:Request,response:Response,next:NextFunction):void=>{
    // Express serves HEAD through matching GET handlers. Charge it against
    // the same route policy; only genuine CORS preflights are answered earlier
    // by the CORS middleware registered before this admission layer.
    const requestMethod = request.method.toUpperCase();
    const method = requestMethod === 'HEAD' ? 'GET' : requestMethod;
    const route=normalizeTrafficControlPath(request.path);
    const moduleName=classifyModule(route);
    const context={module:moduleName,operation: classifyOperation(method, route),method,route,ip:request.ip||request.socket.remoteAddress||'unknown'};
    void engine.consume(context).then(decision=>{
      if(!decision.allowed){
        telemetry.record(moduleName,'rejected');
        telemetry.recordPolicyRejection(decision.rejectedPolicyId);
        onRejected?.();
        const retryAfterSeconds=Math.max(1,Math.ceil(decision.retryAfterMs/1000));
        response.setHeader('Retry-After',String(retryAfterSeconds));
        response.setHeader('Cache-Control','no-store');
        response.status(429).json({statusCode:429,code:'TRAFFIC_CONTROL_LIMIT_EXCEEDED',message:'Request rate limit exceeded. Retry shortly.',retryAfterSeconds});
        return;
      }
      telemetry.record(moduleName,'allowed');next();
    }).catch(error=>{
      const reason:TrafficControlFailureReason=error instanceof TrafficControlUnavailableError?error.reason:'unexpected';
      telemetry.record(moduleName,'unavailable');telemetry.recordFailure(reason);sendUnavailable(response,reason);
    });
  };
}

import { KMSClient } from '@aws-sdk/client-kms';
import { S3Client } from '@aws-sdk/client-s3';
import { STSClient } from '@aws-sdk/client-sts';
import type { AwsModuleOptions } from './AwsConfig.js';
import { validateAwsModuleOptions } from './AwsConfig.js';

export interface AwsClients {
  kms: KMSClient;
  s3: S3Client;
  sts: STSClient;
}

/** Creates process-scoped SDK clients. AWS mode uses the SDK default credential provider chain
 * (workload role, web identity, shared config, ECS/EC2 role); static credentials are never accepted.
 */
export function createAwsClients(input: AwsModuleOptions): AwsClients {
  const options = validateAwsModuleOptions(input);
  const common = {
    region: options.region,
    maxAttempts: options.maxAttempts,
    ...(options.mode === 'localstack' ? {
      endpoint: options.endpoint,
      credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
    } : {}),
  };
  const kms = new KMSClient(common);
  const s3 = new S3Client({
    ...common,
    ...(options.mode === 'localstack' ? { forcePathStyle: true } : {}),
  });
  const sts = new STSClient(common);
  return { kms, s3, sts };
}

export function destroyAwsClients(clients: AwsClients): void {
  clients.kms.destroy();
  clients.s3.destroy();
  clients.sts.destroy();
}

import { DynamicModule, Module, OnModuleDestroy } from '@nestjs/common';
import { KMSClient } from '@aws-sdk/client-kms';
import { S3Client } from '@aws-sdk/client-s3';
import type { AwsModuleOptions } from './AwsConfig.js';
import { validateAwsModuleOptions } from './AwsConfig.js';
import { createAwsClients, destroyAwsClients, type AwsClients } from './AwsClientFactory.js';
import { AwsKmsService } from './AwsKmsService.js';
import { AwsS3Service } from './AwsS3Service.js';
import { AwsS3MultipartService } from './AwsS3MultipartService.js';
import { AWS_KMS_CLIENT, AWS_KMS_SERVICE, AWS_MODULE_OPTIONS, AWS_S3_CLIENT, AWS_S3_SERVICE, AWS_S3_MULTIPART_SERVICE } from './Aws.tokens.js';
class AwsClientLifecycle implements OnModuleDestroy {
  constructor(private readonly clients: AwsClients) {}
  onModuleDestroy(): void { destroyAwsClients(this.clients); }
}
@Module({})
export class AwsModule {
  static register(input: AwsModuleOptions): DynamicModule {
    const options = validateAwsModuleOptions(input);
    const clients = createAwsClients(options);
    const providers = [
      { provide: AWS_MODULE_OPTIONS, useValue: options },
      { provide: AWS_KMS_CLIENT, useValue: clients.kms },
      { provide: AWS_S3_CLIENT, useValue: clients.s3 },
      { provide: AwsClientLifecycle, useFactory: () => new AwsClientLifecycle(clients) },
      { provide: AWS_KMS_SERVICE, useFactory: (client: KMSClient) => new AwsKmsService(client, options.requestTimeoutMs), inject: [AWS_KMS_CLIENT] },
      { provide: AWS_S3_SERVICE, useFactory: (client: S3Client) => new AwsS3Service(client, options.requestTimeoutMs, options.allowDestructiveS3Operations), inject: [AWS_S3_CLIENT] },
      { provide: AWS_S3_MULTIPART_SERVICE, useFactory: (client: S3Client) => new AwsS3MultipartService(client, options.requestTimeoutMs), inject: [AWS_S3_CLIENT] },
      { provide: AwsS3MultipartService, useExisting: AWS_S3_MULTIPART_SERVICE },
      { provide: AwsKmsService, useExisting: AWS_KMS_SERVICE },
      { provide: AwsS3Service, useExisting: AWS_S3_SERVICE },
    ];
    // SDK clients remain private implementation details; consumers receive guarded service facades only.
    return { module: AwsModule, providers, exports: [AWS_MODULE_OPTIONS, AWS_KMS_SERVICE, AWS_S3_SERVICE, AWS_S3_MULTIPART_SERVICE, AwsKmsService, AwsS3Service, AwsS3MultipartService] };
  }
}

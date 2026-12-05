export { AwsModule } from './Aws.module.js';
export type { AwsModuleOptions, AwsRuntimeMode } from './AwsConfig.js';
export { validateAwsModuleOptions } from './AwsConfig.js';
export { AwsKmsService, type AwsKmsPublicKeyResult } from './AwsKmsService.js';
export { AwsS3Service, type AwsS3Object } from './AwsS3Service.js';
export { AwsServiceError, normalizeAwsError, type AwsFailureKind } from './AwsServiceError.js';
export { AWS_KMS_CLIENT, AWS_S3_CLIENT, AWS_KMS_SERVICE, AWS_S3_SERVICE, AWS_MODULE_OPTIONS } from './Aws.tokens.js';

import test from 'node:test';
import assert from 'node:assert/strict';
import { SharedAuditAwsCompositionModule, parseSharedAuditAwsEnvironment } from '../src/Shared/Composition/SharedAuditAwsComposition.module.ts';
import { SharedAuditModule } from '../src/Shared/EventAudit/SharedAudit.module.ts';
import { AuditCheckpointDeliveryWorker } from '../src/Shared/EventAudit/Operations/AuditCheckpointDeliveryWorker.ts';
import { AwsS3AuditCheckpointVerifier } from '../src/Shared/EventAudit/Persistence/AwsS3AuditCheckpointVerifier.ts';
import { AwsModule } from '../src/Shared/Aws/Aws.module.ts';
import { AwsKmsService } from '../src/Shared/Aws/AwsKmsService.ts';
import { AwsS3Service } from '../src/Shared/Aws/AwsS3Service.ts';
import { AWS_KMS_CLIENT, AWS_S3_CLIENT, AWS_STS_CLIENT } from '../src/Shared/Aws/Aws.tokens.ts';

const keyArn = 'arn:aws:kms:eu-central-1:123456789012:key/12345678-1234-1234-1234-123456789012';

test('audit AWS environment parsing is opt-in and requires an explicit provider configuration', () => {
  assert.equal(parseSharedAuditAwsEnvironment({ AUDIT_AWS_ENABLED: 'false' }), null);
  const config = parseSharedAuditAwsEnvironment({
    AUDIT_AWS_ENABLED: 'true',
    AUDIT_AWS_MODE: 'localstack',
    AWS_REGION: 'us-east-1',
    AWS_ENDPOINT: 'http://localhost:4566',
    AUDIT_AWS_KMS_ACTIVE_KEY_ARN: keyArn,
    AUDIT_AWS_KMS_VERIFICATION_KEY_ARNS: keyArn,
    AUDIT_AWS_S3_BUCKET: 'oapi-audit-checkpoints',
    AUDIT_AWS_S3_RETENTION_DAYS: '3650',
    NODE_ENV: 'development',
  });
  assert.equal(config?.aws.mode, 'localstack');
  assert.equal(config?.audit.bucket, 'oapi-audit-checkpoints');
  assert.equal(config?.audit.verificationKeyArns[0], keyArn);
  assert.throws(() => parseSharedAuditAwsEnvironment({
    AUDIT_AWS_ENABLED: 'true', AUDIT_AWS_MODE: 'localstack', AWS_REGION: 'us-east-1',
    AWS_ENDPOINT: 'http://localhost:4566', AUDIT_AWS_KMS_ACTIVE_KEY_ARN: keyArn,
    AUDIT_AWS_KMS_VERIFICATION_KEY_ARNS: 'arn:aws:kms:eu-central-1:123456789012:key/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    AUDIT_AWS_S3_BUCKET: 'oapi-audit-checkpoints',
  }), /AUDIT_AWS_ACTIVE_KEY_MUST_BE_VERIFIABLE/);
  assert.throws(() => parseSharedAuditAwsEnvironment({
    AUDIT_AWS_ENABLED: 'true', AUDIT_AWS_MODE: 'localstack', AWS_REGION: 'us-east-1',
    AWS_ENDPOINT: 'http://localhost:4566', AUDIT_AWS_KMS_ACTIVE_KEY_ARN: keyArn,
    AUDIT_AWS_KMS_VERIFICATION_KEY_ARNS: keyArn, AUDIT_AWS_S3_BUCKET: 'oapi-audit-checkpoints',
    NODE_ENV: 'production',
  }), /AWS_LOCALSTACK_PRODUCTION_FORBIDDEN/);
});

test('composition root wires one AWS module and exposes the independent checkpoint verifier', () => {
  const dynamic = SharedAuditAwsCompositionModule.register({
    aws: { mode: 'localstack', region: 'us-east-1', endpoint: 'http://localhost:4566' },
    audit: {
      activeKeyArn: keyArn, verificationKeyArns: [keyArn],
      bucket: 'oapi-audit-checkpoints', retentionDays: 3650, workerId: 'test-audit-worker',
    },
  });
  const auditModule = dynamic.imports?.find(item => item && typeof item === 'object' && item.module === SharedAuditModule);
  assert.ok(auditModule);
  assert.ok(auditModule.imports?.some(item => item && typeof item === 'object' && item.module === AwsModule));
  assert.ok(auditModule.providers?.some(provider => provider && typeof provider === 'object' && provider.provide === AuditCheckpointDeliveryWorker));
  assert.ok(auditModule.providers?.some(provider => provider && typeof provider === 'object' && provider.provide === AwsS3AuditCheckpointVerifier));
  assert.ok(dynamic.providers?.some(provider => provider === undefined) === false);
  const awsModule = auditModule.imports.find(item => item && typeof item === 'object' && item.module === AwsModule);
  for (const token of [AWS_KMS_CLIENT, AWS_S3_CLIENT, AWS_STS_CLIENT]) {
    awsModule.providers.find(provider => provider && typeof provider === 'object' && provider.provide === token)?.useValue?.destroy();
  }
  assert.ok(dynamic.providers?.length);
  assert.ok([AwsKmsService, AwsS3Service].every(token =>
    auditModule.imports[0].exports.includes(token)));
});

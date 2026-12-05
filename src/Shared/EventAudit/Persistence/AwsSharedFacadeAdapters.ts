import type { AwsKmsService } from '../../Aws/AwsKmsService.js';
import type { AwsS3Service } from '../../Aws/AwsS3Service.js';
import {
  AwsKmsAuditCryptoProvider,
  type AwsKmsPublicKey,
} from './AwsKmsAuditCryptoProvider.js';
import {
  AwsS3ImmutableAuditCheckpointStore,
  type AwsS3AssertBucketReady,
  type AwsS3GetCheckpointOperation,
  type AwsS3PutCheckpointOperation,
} from './AwsS3ImmutableAuditCheckpointStore.js';
import {
  AwsS3AuditCheckpointVerifier,
  type AwsS3ListCheckpointVersionsOperation,
  type AwsS3ReadCheckpointVersionOperation,
} from './AwsS3AuditCheckpointVerifier.js';
import type { AuditCryptoProvider } from './AuditKeyProvider.js';

export interface AwsKmsAuditProviderOptions {
  activeKeyArn: string;
  /** Include every still-valid historical public key to preserve verification across rotation. */
  verificationKeyArns: readonly string[];
  timeoutMs?: number;
}

/**
 * Bridges EventAudit's domain-facing crypto port to the public Shared/Aws KMS facade.
 * No AWS SDK command, client, credential or endpoint crosses this boundary.
 */
export async function createAwsKmsAuditCryptoProvider(
  kms: AwsKmsService,
  options: AwsKmsAuditProviderOptions,
): Promise<AwsKmsAuditCryptoProvider> {
  if (!options.verificationKeyArns.includes(options.activeKeyArn)) {
    throw new TypeError('AWS_KMS_AUDIT_ACTIVE_KEY_MUST_BE_VERIFIABLE');
  }
  const publicKeys: Record<string, AwsKmsPublicKey> = Object.create(null) as Record<string, AwsKmsPublicKey>;
  for (const keyArn of [...new Set(options.verificationKeyArns)]) {
    const key = await kms.getPublicKey(keyArn);
    publicKeys[keyArn] = {
      keyMaterial: key.publicKey,
      keySpec: key.keySpec as AwsKmsPublicKey['keySpec'],
      keyUsage: key.keyUsage as AwsKmsPublicKey['keyUsage'],
      signingAlgorithms: key.signingAlgorithms,
    };
  }
  return new AwsKmsAuditCryptoProvider(
    options.activeKeyArn,
    publicKeys,
    async input => {
      const result = await kms.sign({
        keyId: input.KeyId,
        digest: input.Message,
        signingAlgorithm: input.SigningAlgorithm,
      });
      return {
        KeyId: result.keyId,
        Signature: result.signature,
        SigningAlgorithm: result.signingAlgorithm,
      };
    },
    { ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}) },
  );
}

export interface AwsS3AuditCheckpointOptions {
  bucket: string;
  prefix?: string;
  retentionDays: number;
  maxCheckpoints?: number;
  maxCheckpointBytes?: number;
}

function asPreconditionFailure(error: unknown): never {
  if (error && typeof error === 'object' &&
      (error as { code?: unknown }).code === 'AWS_S3_CONDITIONAL_WRITE_CONFLICT') {
    const conflict = new Error('S3 conditional checkpoint already exists');
    conflict.name = 'PreconditionFailed';
    throw conflict;
  }
  throw error;
}

/**
 * Creates EventAudit persistence adapters backed exclusively by Shared/Aws service facades.
 * The domain adapter retains checkpoint semantics; this bridge only translates transport DTOs.
 */
export function createAwsS3AuditCheckpointAdapters(
  s3: AwsS3Service,
  crypto: AuditCryptoProvider,
  options: AwsS3AuditCheckpointOptions,
): {
  store: AwsS3ImmutableAuditCheckpointStore;
  verifier: AwsS3AuditCheckpointVerifier;
} {
  const putObject: AwsS3PutCheckpointOperation = async input => {
    try {
      const result = await s3.putObject({
        bucket: input.Bucket,
        key: input.Key,
        body: input.Body,
        contentType: input.ContentType,
        ifNoneMatch: input.IfNoneMatch,
        objectLockMode: input.ObjectLockMode,
        retainUntil: input.ObjectLockRetainUntilDate,
        checksumSha256: input.ChecksumSHA256,
      });
      return result.versionId ? { VersionId: result.versionId } : {};
    } catch (error) {
      return asPreconditionFailure(error);
    }
  };

  const getExistingObject: AwsS3GetCheckpointOperation = async input => {
    const [object, retention] = await Promise.all([
      s3.getObject({ bucket: input.Bucket, key: input.Key, maxBytes: 5 * 1024 * 1024 }),
      s3.getRetention({ bucket: input.Bucket, key: input.Key }),
    ]);
    if (!object.checksumVerified || !object.versionId || object.versionId === 'null') {
      throw new Error('AWS_S3_AUDIT_EXISTING_CHECKPOINT_INTEGRITY_UNVERIFIED');
    }
    return {
      Body: object.body,
      VersionId: object.versionId,
      ObjectLockMode: retention.mode,
      RetainUntilDate: retention.retainUntil,
    };
  };

  const assertBucketReady: AwsS3AssertBucketReady = () => s3.getBucketReadiness(options.bucket);

  const listVersions: AwsS3ListCheckpointVersionsOperation = async input => {
    const page = await s3.listObjectVersions({
      bucket: input.Bucket,
      prefix: input.Prefix,
      ...(input.KeyMarker ? { keyMarker: input.KeyMarker } : {}),
      ...(input.VersionIdMarker ? { versionIdMarker: input.VersionIdMarker } : {}),
      maxKeys: input.MaxKeys,
    });
    return {
      Versions: page.versions.map(item => ({
        Key: item.key, VersionId: item.versionId, IsLatest: item.isLatest,
      })),
      DeleteMarkers: page.deleteMarkers.map(item => ({
        Key: item.key, VersionId: item.versionId, IsLatest: item.isLatest,
      })),
      IsTruncated: page.isTruncated,
      ...(page.nextKeyMarker ? { NextKeyMarker: page.nextKeyMarker } : {}),
      ...(page.nextVersionIdMarker ? { NextVersionIdMarker: page.nextVersionIdMarker } : {}),
    };
  };

  const readVersion: AwsS3ReadCheckpointVersionOperation = async input => {
    const [object, retention] = await Promise.all([
      s3.getObject({
        bucket: input.Bucket, key: input.Key, versionId: input.VersionId,
        maxBytes: options.maxCheckpointBytes ?? 16_384,
      }),
      s3.getRetention({ bucket: input.Bucket, key: input.Key, versionId: input.VersionId }),
    ]);
    if (!object.checksumVerified || !object.versionId || !object.checksumSha256) {
      throw new Error('AWS_S3_AUDIT_CHECKPOINT_INTEGRITY_UNVERIFIED');
    }
    return {
      Body: object.body,
      VersionId: object.versionId,
      ObjectLockMode: retention.mode,
      RetainUntilDate: retention.retainUntil,
      ChecksumSHA256: object.checksumSha256,
    };
  };

  return {
    store: new AwsS3ImmutableAuditCheckpointStore(
      options.bucket, crypto, putObject, getExistingObject, assertBucketReady,
      { ...(options.prefix ? { prefix: options.prefix } : {}), retentionDays: options.retentionDays },
    ),
    verifier: new AwsS3AuditCheckpointVerifier(
      options.bucket, crypto, listVersions, readVersion,
      { ...(options.prefix ? { prefix: options.prefix } : {}), ...(options.maxCheckpoints !== undefined ? { maxCheckpoints: options.maxCheckpoints } : {}), ...(options.maxCheckpointBytes !== undefined ? { maxCheckpointBytes: options.maxCheckpointBytes } : {}) },
    ),
  };
}

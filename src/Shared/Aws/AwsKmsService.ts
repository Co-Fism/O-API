import { DescribeKeyCommand, GetPublicKeyCommand, SignCommand, VerifyCommand, type KMSClient } from '@aws-sdk/client-kms';
import { AwsServiceError, withAwsErrorMapping } from './AwsServiceError.js';

const KEY_ARN = /^arn:(aws|aws-us-gov|aws-cn):kms:[a-z0-9-]+:\d{12}:key\/[A-Za-z0-9-]+$/;
const SIGNING_ALGORITHMS = new Set(['ECDSA_SHA_256', 'ECDSA_SHA_384', 'ECDSA_SHA_512', 'RSASSA_PSS_SHA_256', 'RSASSA_PSS_SHA_384', 'RSASSA_PSS_SHA_512', 'RSASSA_PKCS1_V1_5_SHA_256', 'RSASSA_PKCS1_V1_5_SHA_384', 'RSASSA_PKCS1_V1_5_SHA_512']);
export interface AwsKmsPublicKeyResult { keyId: string; keySpec: string; keyUsage: string; signingAlgorithms: readonly string[]; publicKey: Uint8Array; }

export class AwsKmsService {
  constructor(private readonly client: KMSClient, private readonly timeoutMs = 5000) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000) throw new TypeError('AWS_KMS_TIMEOUT_INVALID');
  }

  async sign(input: { keyId: string; digest: Uint8Array; signingAlgorithm: string }): Promise<{ keyId: string; signature: Uint8Array; signingAlgorithm: string }> {
    this.assertKeyId(input.keyId);
    if (!(input.digest instanceof Uint8Array) || input.digest.byteLength !== 32 || !SIGNING_ALGORITHMS.has(input.signingAlgorithm)) throw new TypeError('AWS_KMS_SIGN_INPUT_INVALID');
    const result = await this.send(signal => this.client.send(new SignCommand({
      KeyId: input.keyId, Message: input.digest, MessageType: 'DIGEST', SigningAlgorithm: input.signingAlgorithm as never,
    }), { abortSignal: signal }));
    if (result.KeyId !== input.keyId || !(result.Signature instanceof Uint8Array) || result.Signature.byteLength < 64 ||
        result.Signature.byteLength > 1024 || result.SigningAlgorithm !== input.signingAlgorithm) throw new Error('AWS_KMS_SIGN_RESPONSE_INVALID');
    return { keyId: result.KeyId, signature: result.Signature, signingAlgorithm: result.SigningAlgorithm };
  }

  async verify(input: { keyId: string; digest: Uint8Array; signature: Uint8Array; signingAlgorithm: string }): Promise<boolean> {
    this.assertKeyId(input.keyId);
    if (!(input.digest instanceof Uint8Array) || input.digest.byteLength !== 32 || !(input.signature instanceof Uint8Array) ||
        input.signature.byteLength < 64 || input.signature.byteLength > 1024 || !SIGNING_ALGORITHMS.has(input.signingAlgorithm)) throw new TypeError('AWS_KMS_VERIFY_INPUT_INVALID');
    const result = await this.send(signal => this.client.send(new VerifyCommand({
      KeyId: input.keyId, Message: input.digest, MessageType: 'DIGEST', Signature: input.signature,
      SigningAlgorithm: input.signingAlgorithm as never,
    }), { abortSignal: signal }));
    if (result.KeyId !== input.keyId || result.SigningAlgorithm !== input.signingAlgorithm) throw new Error('AWS_KMS_VERIFY_RESPONSE_INVALID');
    return result.SignatureValid === true;
  }

  async getPublicKey(keyId: string): Promise<AwsKmsPublicKeyResult> {
    this.assertKeyId(keyId);
    const result = await this.send(signal => this.client.send(new GetPublicKeyCommand({ KeyId: keyId }), { abortSignal: signal }));
    if (result.KeyId !== keyId || !(result.PublicKey instanceof Uint8Array) || typeof result.KeySpec !== 'string' ||
        typeof result.KeyUsage !== 'string' || !Array.isArray(result.SigningAlgorithms)) throw new Error('AWS_KMS_PUBLIC_KEY_RESPONSE_INVALID');
    return { keyId, keySpec: result.KeySpec, keyUsage: result.KeyUsage, signingAlgorithms: result.SigningAlgorithms, publicKey: result.PublicKey };
  }

  async describeKey(keyId: string): Promise<{ keyId: string; arn: string; enabled: boolean; keyState: string; keyUsage: string; keySpec: string }> {
    this.assertKeyId(keyId);
    const result = await this.send(signal => this.client.send(new DescribeKeyCommand({ KeyId: keyId }), { abortSignal: signal }));
    const key = result.KeyMetadata;
    if (!key || key.Arn !== keyId || !key.KeyId || typeof key.Enabled !== 'boolean' || typeof key.KeyState !== 'string' ||
        typeof key.KeyUsage !== 'string' || typeof key.KeySpec !== 'string') throw new Error('AWS_KMS_KEY_METADATA_INVALID');
    return { keyId: key.KeyId, arn: key.Arn, enabled: key.Enabled, keyState: key.KeyState, keyUsage: key.KeyUsage, keySpec: key.KeySpec };
  }

  private assertKeyId(value: string): void {
    if (typeof value !== 'string' || !KEY_ARN.test(value)) throw new TypeError('AWS_KMS_KEY_ARN_INVALID');
  }

  private async send<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    return withAwsErrorMapping(async () => {
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([operation(controller.signal), new Promise<never>((_, reject) => {
          timer = setTimeout(() => { controller.abort(); reject(new AwsServiceError('AWS_KMS_REQUEST_TIMEOUT', 'TRANSIENT')); }, this.timeoutMs);
        })]);
      } finally { if (timer) clearTimeout(timer); }
    });
  }
}

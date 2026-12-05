import { DecryptCommand, DescribeKeyCommand, EncryptCommand, GenerateDataKeyCommand, GenerateDataKeyWithoutPlaintextCommand, GetPublicKeyCommand, SignCommand, VerifyCommand, type KMSClient } from '@aws-sdk/client-kms';
import { executeAwsRequest } from './AwsRequestExecutor.js';
import { AwsServiceError } from './AwsServiceError.js';

const KEY_ARN = /^arn:[a-z0-9-]+:kms:[a-z0-9-]+:\d{12}:key\/[A-Za-z0-9-]+$/;
const DIGEST_LENGTH_BY_ALGORITHM: Readonly<Record<string, number>> = Object.freeze({
  ECDSA_SHA_256: 32,
  ECDSA_SHA_384: 48,
  ECDSA_SHA_512: 64,
  RSASSA_PSS_SHA_256: 32,
  RSASSA_PSS_SHA_384: 48,
  RSASSA_PSS_SHA_512: 64,
  RSASSA_PKCS1_V1_5_SHA_256: 32,
  RSASSA_PKCS1_V1_5_SHA_384: 48,
  RSASSA_PKCS1_V1_5_SHA_512: 64,
});
export interface AwsKmsPublicKeyResult { keyId: string; keySpec: string; keyUsage: string; signingAlgorithms: readonly string[]; publicKey: Uint8Array; }

export class AwsKmsService {
  #client: KMSClient;
  constructor(client: KMSClient, private readonly timeoutMs = 5000) {
    this.#client = client;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000) throw new TypeError('AWS_KMS_TIMEOUT_INVALID');
  }

  async sign(input: { keyId: string; digest: Uint8Array; signingAlgorithm: string }): Promise<{ keyId: string; signature: Uint8Array; signingAlgorithm: string }> {
    this.assertKeyId(input.keyId);
    this.assertDigest(input.digest, input.signingAlgorithm, 'AWS_KMS_SIGN_INPUT_INVALID');
    const result = await this.send(signal => this.#client.send(new SignCommand({
      KeyId: input.keyId, Message: input.digest, MessageType: 'DIGEST', SigningAlgorithm: input.signingAlgorithm as never,
    }), { abortSignal: signal }));
    if (result.KeyId !== input.keyId || !(result.Signature instanceof Uint8Array) || result.Signature.byteLength < 64 ||
        result.Signature.byteLength > 1024 || result.SigningAlgorithm !== input.signingAlgorithm) throw new Error('AWS_KMS_SIGN_RESPONSE_INVALID');
    return { keyId: result.KeyId, signature: result.Signature, signingAlgorithm: result.SigningAlgorithm };
  }

  async verify(input: { keyId: string; digest: Uint8Array; signature: Uint8Array; signingAlgorithm: string }): Promise<boolean> {
    this.assertKeyId(input.keyId);
    this.assertDigest(input.digest, input.signingAlgorithm, 'AWS_KMS_VERIFY_INPUT_INVALID');
    if (!(input.signature instanceof Uint8Array) || input.signature.byteLength < 64 || input.signature.byteLength > 1024) {
      throw new TypeError('AWS_KMS_VERIFY_INPUT_INVALID');
    }
    let result: { KeyId?: string | undefined; SigningAlgorithm?: string | undefined; SignatureValid?: boolean | undefined };
    try {
      result = await this.send(signal => this.#client.send(new VerifyCommand({
        KeyId: input.keyId, Message: input.digest, MessageType: 'DIGEST', Signature: input.signature,
        SigningAlgorithm: input.signingAlgorithm as never,
      }), { abortSignal: signal }));
    } catch (error) {
      // KMS reports a cryptographically invalid signature as an exception on some
      // compatible providers (including LocalStack), while others return
      // SignatureValid=false. Both represent the same verification outcome.
      if (error instanceof AwsServiceError && error.code === 'KMSInvalidSignatureException') return false;
      throw error;
    }
    if (result.KeyId !== input.keyId || result.SigningAlgorithm !== input.signingAlgorithm) throw new Error('AWS_KMS_VERIFY_RESPONSE_INVALID');
    return result.SignatureValid === true;
  }


  async encrypt(input: { keyId: string; plaintext: Uint8Array; encryptionContext?: Readonly<Record<string, string>> }): Promise<{ keyId: string; ciphertext: Uint8Array }> {
    this.assertKeyId(input.keyId);
    if (!(input.plaintext instanceof Uint8Array) || input.plaintext.byteLength < 1 || input.plaintext.byteLength > 4096) {
      throw new TypeError('AWS_KMS_ENCRYPT_INPUT_INVALID');
    }
    const encryptionContext = this.validateEncryptionContext(input.encryptionContext);
    const result = await this.send(signal => this.#client.send(new EncryptCommand({
      KeyId: input.keyId, Plaintext: input.plaintext,
      ...(encryptionContext ? { EncryptionContext: encryptionContext } : {}),
    }), { abortSignal: signal }));
    if (result.KeyId !== input.keyId || !(result.CiphertextBlob instanceof Uint8Array) ||
        result.CiphertextBlob.byteLength < 1 || result.CiphertextBlob.byteLength > 6144) {
      throw new Error('AWS_KMS_ENCRYPT_RESPONSE_INVALID');
    }
    return { keyId: result.KeyId, ciphertext: result.CiphertextBlob };
  }

  async decrypt(input: { keyId: string; ciphertext: Uint8Array; encryptionContext?: Readonly<Record<string, string>> }): Promise<{ keyId: string; plaintext: Uint8Array }> {
    this.assertKeyId(input.keyId);
    if (!(input.ciphertext instanceof Uint8Array) || input.ciphertext.byteLength < 1 || input.ciphertext.byteLength > 6144) {
      throw new TypeError('AWS_KMS_DECRYPT_INPUT_INVALID');
    }
    const encryptionContext = this.validateEncryptionContext(input.encryptionContext);
    const result = await this.send(signal => this.#client.send(new DecryptCommand({
      KeyId: input.keyId, CiphertextBlob: input.ciphertext,
      ...(encryptionContext ? { EncryptionContext: encryptionContext } : {}),
    }), { abortSignal: signal }));
    if (result.KeyId !== input.keyId || !(result.Plaintext instanceof Uint8Array) || result.Plaintext.byteLength > 4096) {
      throw new Error('AWS_KMS_DECRYPT_RESPONSE_INVALID');
    }
    return { keyId: result.KeyId, plaintext: result.Plaintext };
  }

  async generateDataKey(input: { keyId: string; keySpec: 'AES_128' | 'AES_256'; encryptionContext?: Readonly<Record<string, string>> }): Promise<{ keyId: string; plaintext: Uint8Array; ciphertext: Uint8Array }> {
    this.assertKeyId(input.keyId);
    if (input.keySpec !== 'AES_128' && input.keySpec !== 'AES_256') throw new TypeError('AWS_KMS_DATA_KEY_SPEC_INVALID');
    const encryptionContext = this.validateEncryptionContext(input.encryptionContext);
    const result = await this.send(signal => this.#client.send(new GenerateDataKeyCommand({
      KeyId: input.keyId, KeySpec: input.keySpec,
      ...(encryptionContext ? { EncryptionContext: encryptionContext } : {}),
    }), { abortSignal: signal }));
    const expectedLength = input.keySpec === 'AES_128' ? 16 : 32;
    if (result.KeyId !== input.keyId || !(result.Plaintext instanceof Uint8Array) ||
        result.Plaintext.byteLength !== expectedLength || !(result.CiphertextBlob instanceof Uint8Array) ||
        result.CiphertextBlob.byteLength < 1 || result.CiphertextBlob.byteLength > 6144) {
      throw new Error('AWS_KMS_DATA_KEY_RESPONSE_INVALID');
    }
    return { keyId: result.KeyId, plaintext: result.Plaintext, ciphertext: result.CiphertextBlob };
  }

  async generateDataKeyWithoutPlaintext(input: { keyId: string; keySpec: 'AES_128' | 'AES_256'; encryptionContext?: Readonly<Record<string, string>> }): Promise<{ keyId: string; ciphertext: Uint8Array }> {
    this.assertKeyId(input.keyId);
    if (input.keySpec !== 'AES_128' && input.keySpec !== 'AES_256') throw new TypeError('AWS_KMS_DATA_KEY_SPEC_INVALID');
    const encryptionContext = this.validateEncryptionContext(input.encryptionContext);
    const result = await this.send(signal => this.#client.send(new GenerateDataKeyWithoutPlaintextCommand({
      KeyId: input.keyId, KeySpec: input.keySpec,
      ...(encryptionContext ? { EncryptionContext: encryptionContext } : {}),
    }), { abortSignal: signal }));
    if (result.KeyId !== input.keyId || !(result.CiphertextBlob instanceof Uint8Array) ||
        result.CiphertextBlob.byteLength < 1 || result.CiphertextBlob.byteLength > 6144) {
      throw new Error('AWS_KMS_DATA_KEY_RESPONSE_INVALID');
    }
    return { keyId: result.KeyId, ciphertext: result.CiphertextBlob };
  }

  async getPublicKey(keyId: string): Promise<AwsKmsPublicKeyResult> {
    this.assertKeyId(keyId);
    const result = await this.send(signal => this.#client.send(new GetPublicKeyCommand({ KeyId: keyId }), { abortSignal: signal }));
    if (result.KeyId !== keyId || !(result.PublicKey instanceof Uint8Array) || typeof result.KeySpec !== 'string' ||
        typeof result.KeyUsage !== 'string' || !Array.isArray(result.SigningAlgorithms)) throw new Error('AWS_KMS_PUBLIC_KEY_RESPONSE_INVALID');
    return { keyId, keySpec: result.KeySpec, keyUsage: result.KeyUsage, signingAlgorithms: result.SigningAlgorithms, publicKey: result.PublicKey };
  }

  async describeKey(keyId: string): Promise<{ keyId: string; arn: string; enabled: boolean; keyState: string; keyUsage: string; keySpec: string }> {
    this.assertKeyId(keyId);
    const result = await this.send(signal => this.#client.send(new DescribeKeyCommand({ KeyId: keyId }), { abortSignal: signal }));
    const key = result.KeyMetadata;
    if (!key || key.Arn !== keyId || !key.KeyId || typeof key.Enabled !== 'boolean' || typeof key.KeyState !== 'string' ||
        typeof key.KeyUsage !== 'string' || typeof key.KeySpec !== 'string') throw new Error('AWS_KMS_KEY_METADATA_INVALID');
    return { keyId: key.KeyId, arn: key.Arn, enabled: key.Enabled, keyState: key.KeyState, keyUsage: key.KeyUsage, keySpec: key.KeySpec };
  }

  private assertKeyId(value: string): void {
    if (typeof value !== 'string' || !KEY_ARN.test(value)) throw new TypeError('AWS_KMS_KEY_ARN_INVALID');
  }


  private validateEncryptionContext(context?: Readonly<Record<string, string>>): Record<string, string> | undefined {
    if (context === undefined) return undefined;
    if (!context || typeof context !== 'object' || Array.isArray(context) ||
        (Object.getPrototypeOf(context) !== Object.prototype && Object.getPrototypeOf(context) !== null)) {
      throw new TypeError('AWS_KMS_ENCRYPTION_CONTEXT_INVALID');
    }
    const entries = Object.entries(context);
    if (entries.length < 1 || entries.length > 32) throw new TypeError('AWS_KMS_ENCRYPTION_CONTEXT_INVALID');
    const normalized = Object.create(null) as Record<string, string>;
    let totalBytes = 0;
    for (const [key, value] of entries.sort(([left], [right]) => left.localeCompare(right))) {
      if (typeof value !== 'string' || Buffer.byteLength(key, 'utf8') < 1 || Buffer.byteLength(key, 'utf8') > 256 ||
          Buffer.byteLength(value, 'utf8') < 1 || Buffer.byteLength(value, 'utf8') > 256) {
        throw new TypeError('AWS_KMS_ENCRYPTION_CONTEXT_INVALID');
      }
      totalBytes += Buffer.byteLength(key, 'utf8') + Buffer.byteLength(value, 'utf8');
      if (totalBytes > 8192) throw new TypeError('AWS_KMS_ENCRYPTION_CONTEXT_INVALID');
      normalized[key] = value;
    }
    return normalized;
  }

  private assertDigest(digest: Uint8Array, algorithm: string, code: string): void {
    const expectedLength = DIGEST_LENGTH_BY_ALGORITHM[algorithm];
    if (!(digest instanceof Uint8Array) || expectedLength === undefined || digest.byteLength !== expectedLength) throw new TypeError(code);
  }

  private send<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    return executeAwsRequest(operation, this.timeoutMs, 'AWS_KMS_REQUEST_TIMEOUT');
  }
}

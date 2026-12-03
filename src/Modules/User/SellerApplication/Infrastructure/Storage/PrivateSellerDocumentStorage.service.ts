import {
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';

@Injectable()
export class PrivateSellerDocumentStorage {
  private readonly root = path.resolve(
    process.env.PRIVATE_SELLER_DOCUMENT_DIR ??
      path.join(process.cwd(), 'private-data', 'seller-applications'),
  );

  private async ensurePrivateRoot(): Promise<void> {
    const publicRoot = path.resolve(process.cwd(), 'public');
    const isInsidePublicDirectory =
      this.root === publicRoot || this.root.startsWith(publicRoot + path.sep);
    if (isInsidePublicDirectory) {
      throw new InternalServerErrorException(
        'Private seller documents directory must not be inside the public directory.',
      );
    }
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
    const [actualRoot, actualPublicRoot] = await Promise.all([
      fs.realpath(this.root),
      fs.realpath(publicRoot).catch(() => publicRoot),
    ]);
    if (actualRoot === actualPublicRoot || actualRoot.startsWith(actualPublicRoot + path.sep)) {
      throw new InternalServerErrorException(
        'Private seller documents directory resolves inside the public directory.',
      );
    }
    await fs.chmod(actualRoot, 0o700);
  }

  private key(): Buffer {
    const raw = process.env.PRIVATE_SELLER_DOCUMENT_KEY;

    if (!raw || !/^[a-fA-F0-9]{64}$/.test(raw)) {
      throw new InternalServerErrorException(
        'PRIVATE_SELLER_DOCUMENT_KEY must be configured as 64 hexadecimal characters.',
      );
    }

    return Buffer.from(raw, 'hex');
  }

  async put(buffer: Buffer): Promise<{ storageKey: string }> {
    await this.ensurePrivateRoot();

    const id = randomUUID();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(), iv);
    const encrypted = Buffer.concat([
      cipher.update(buffer),
      cipher.final(),
    ]);
    const payload = Buffer.concat([
      Buffer.from('OSD1'),
      iv,
      cipher.getAuthTag(),
      encrypted,
    ]);
    const file = path.join(this.root, id + '.enc');

    await fs.writeFile(file, payload, {
      flag: 'wx',
      mode: 0o600,
    });
    await fs.chmod(file, 0o600);

    return { storageKey: id };
  }

  async get(storageKey: string): Promise<Buffer> {
    await this.ensurePrivateRoot();

    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(storageKey)) {
      throw new NotFoundException('Document not found.');
    }

    let payload: Buffer;

    try {
      payload = await fs.readFile(
        path.join(this.root, storageKey + '.enc'),
      );
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'ENOENT'
      ) {
        throw new NotFoundException('Document not found.');
      }
      throw new ServiceUnavailableException('Private document storage is temporarily unavailable.');
    }

    if (
      payload.length < 32 ||
      payload.subarray(0, 4).toString() !== 'OSD1'
    ) {
      throw new InternalServerErrorException('Stored document is invalid.');
    }

    try {
      const decipher = createDecipheriv(
        'aes-256-gcm',
        this.key(),
        payload.subarray(4, 16),
      );

      decipher.setAuthTag(payload.subarray(16, 32));

      return Buffer.concat([
        decipher.update(payload.subarray(32)),
        decipher.final(),
      ]);
    } catch {
      throw new InternalServerErrorException(
        'Document integrity verification failed.',
      );
    }
  }

  async delete(storageKey: string): Promise<void> {
    await this.ensurePrivateRoot();

    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(storageKey)) {
      return;
    }

    try {
      await fs.unlink(path.join(this.root, storageKey + '.enc'));
    } catch (error) {
      if (
        !error ||
        typeof error !== 'object' ||
        !('code' in error) ||
        error.code !== 'ENOENT'
      ) {
        throw error;
      }
    }
  }
}

import {
  SellerApplicationException,
  SellerApplicationErrorReason,
} from '../Exceptions/SellerApplication.exception.js';

export interface SellerApplicationDocumentProps {
  id: string;
  storageKey: string;
  originalName: string;
  mimeType: string;
  size: number;
  uploadedAt: Date;
}

const MIME_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
];

export class SellerApplicationDocument {
  private constructor(
    private readonly props: SellerApplicationDocumentProps,
  ) {}

  static create(
    props: SellerApplicationDocumentProps,
  ): SellerApplicationDocument {
    const isInvalid =
      !props.id?.trim() ||
      !/^[0-9a-f-]{36}$/i.test(props.storageKey) ||
      !props.originalName?.trim() ||
      !MIME_TYPES.includes(props.mimeType) ||
      !Number.isSafeInteger(props.size) ||
      props.size < 1 ||
      props.size > 10 * 1024 * 1024 ||
      !(props.uploadedAt instanceof Date) ||
      Number.isNaN(props.uploadedAt.getTime());

    if (isInvalid) {
      throw SellerApplicationException.ex(
        SellerApplicationErrorReason.DOCUMENT_INVALID,
      );
    }

    return new SellerApplicationDocument({
      ...props,
      uploadedAt: new Date(props.uploadedAt),
    });
  }

  getId(): string {
    return this.props.id;
  }

  toPrimitives(): SellerApplicationDocumentProps {
    return {
      ...this.props,
      uploadedAt: new Date(this.props.uploadedAt),
    };
  }
}

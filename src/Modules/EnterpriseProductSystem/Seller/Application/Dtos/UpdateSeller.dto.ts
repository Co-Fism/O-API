import { PartialType } from '@nestjs/swagger';
import { CreateSellerDto } from './CreateSeller.dto.js';

/** تمام فیلدهای اطلاعات عمومی غرفه اختیاری هستند؛ فقط فیلدهای ارسال‌شده تغییر می‌کنند. */
export class UpdateSellerDto extends PartialType(CreateSellerDto) {}

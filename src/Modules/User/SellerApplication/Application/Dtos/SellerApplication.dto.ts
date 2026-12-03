import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsObject, IsOptional, IsString, IsUUID, IsMongoId, MaxLength, MinLength } from 'class-validator';

export class SaveSellerApplicationDto {
  @ApiPropertyOptional({
    type: 'object',
    description: 'پروفایل تایپ‌شده؛ فیلدهای مجاز: businessType، legalName، storefrontName، province، nationalId، registrationNumber، representativeName، representativeNationalId، city، address، taxNumber و licenseNumber. فیلدها می‌توانند در چند مرحله ارسال شوند.',
    example: { legalName: 'شرکت نمونه', nationalId: '0123456789', storefrontName: 'فروشگاه نمونه', businessType: 'REGISTERED_COMPANY', registrationNumber: '12345', representativeName: 'مدیر نمونه', representativeNationalId: '0123456789', province: 'تهران' },
    additionalProperties: false,
  })
  @IsOptional()
  @IsObject()
  profile?: Record<string, unknown>;
}

export class RequestSellerContactOtpDto {
  @ApiPropertyOptional({ enum: ['EMAIL', 'SMS'], example: 'EMAIL', description: 'کانال اختیاری برای ارسال کد. در صورت عدم ارسال، اولویت تنظیم‌شده سرور اعمال می‌شود (پیش‌فرض EMAIL و سپس SMS).' })
  @IsOptional()
  @IsIn(['EMAIL', 'SMS'])
  channel?: 'EMAIL' | 'SMS';
}

export class VerifySellerContactDto {
  @ApiProperty({ format: 'uuid', description: 'شناسه challenge برگشتی از endpoint ارسال OTP', example: 'd9428888-122b-4a75-8153-7c7f5a3b2a11' })
  @IsUUID()
  requestId!: string;

  @ApiProperty({ minLength: 6, maxLength: 6, example: '483921', description: 'کد شش‌رقمی یک‌بارمصرف؛ پس از موفقیت مصرف می‌شود.' })
  @IsString()
  @MinLength(6)
  @MaxLength(6)
  code!: string;
}

export class AssignSellerApplicationReviewerDto {
  @ApiProperty({ example: '665f1a2b3c4d5e6f708192a3', description: 'شناسه حساب ADMIN با سطح HIGH_ACCESS/OWNER یا DEVELOPER که مسئول بررسی می‌شود.' })
  @IsString()
  @IsMongoId()
  reviewerId!: string;
}

export class SellerApplicationDecisionDto {
  @ApiPropertyOptional({ maxLength: 1000, example: 'تصویر مدرک ثبتی خوانا نیست؛ لطفاً نسخه واضح‌تر بارگذاری شود.', description: 'دلیل تصمیم یا موارد نیازمند اصلاح؛ حداکثر ۱۰۰۰ نویسه.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;
}

export class CompleteSellerActivationDto {
  @ApiProperty({ minLength: 5, maxLength: 30, example: 'sample_seller', description: 'نام کاربری جدید حساب فروشنده؛ فقط حروف انگلیسی، عدد و زیرخط مجاز است؛ نقطه و خط تیره پذیرفته نیستند.' })
  @IsString()
  @MinLength(5)
  @MaxLength(30)
  username!: string;

  @ApiProperty({ minLength: 8, maxLength: 64, format: 'password', example: 'Use-a-strong-password-2026', description: 'رمز عبور جدید. فقط روی HTTPS ارسال شود و هرگز از طریق پیامک/ایمیل ارسال نمی‌شود.' })
  @IsString()
  @MinLength(8)
  @MaxLength(64)
  password!: string;

  @ApiProperty({ format: 'uuid', description: 'شناسه challenge حاصل از درخواست OTP برای فعال‌سازی.' })
  @IsUUID()
  requestId!: string;

  @ApiProperty({ minLength: 6, maxLength: 6, example: '483921', description: 'کد OTP شش‌رقمی و یک‌بارمصرف.' })
  @IsString()
  @MinLength(6)
  @MaxLength(6)
  code!: string;

  @ApiProperty({ type: Boolean, example: true, description: 'تأیید صریح شرایط فروشندگی؛ بدون true فعال‌سازی انجام نمی‌شود.' })
  @IsBoolean()
  acceptedTerms!: boolean;
}

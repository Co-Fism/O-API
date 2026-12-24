import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, ParseIntPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../../../Shared/Guards/JwtAuth.guard.js';
import { RolesGuard } from '../../../../Shared/Guards/Roles.guard.js';
import { GetUser } from '../../../../Shared/Decorators/GetUser.decorator.js';
import { Roles } from '../../../../Shared/Decorators/Roles.decorator.js';
import { SellerApplicationUserRole } from '../Ports/SellerApplicationUserGateway.port.js';
import { SellerApplicationService } from '../Services/SellerApplication.service.js';
import { SaveSellerApplicationDto, RequestSellerContactOtpDto, VerifySellerContactDto, SellerApplicationDecisionDto, CompleteSellerActivationDto, AssignSellerApplicationReviewerDto } from '../Dtos/SellerApplication.dto.js';
import { SellerApplicationStatus } from '../../Domain/Enums/SellerApplicationStatus.enum.js';
import { SellerBusinessType } from '../../PCCSellerApplication/Domain/Policies/SellerApplicationVerification.policy.js';

@ApiTags('User / Seller Application')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('users')
export class SellerApplicationController {
  constructor(@Inject(SellerApplicationService) private readonly service: SellerApplicationService) {}

  @Post('me/seller-applications')
  @Roles(SellerApplicationUserRole.USER, SellerApplicationUserRole.CUSTOMER)
  @ApiOperation({ summary: 'ایجاد یا بازیابی پیش‌نویس درخواست فروشندگی', description: 'برای کاربر احراز هویت‌شده USER/CUSTOMER یک پیش‌نویس ایجاد می‌کند یا پیش‌نویس قابل ویرایش موجود را به‌روزرسانی می‌کند. وجود درخواست فعال و غیرقابل‌ویرایش مانع ایجاد درخواست جدید است؛ سوابق CANCELLED_BY_APPLICANT حفظ می‌شوند اما مانع درخواست مجدد نیستند. ارسال profile اختیاری و تدریجی است.' })
  @ApiResponse({ status: 201, description: 'پیش‌نویس ایجاد/ذخیره شد.' })
  @ApiResponse({ status: 401, description: 'توکن نامعتبر یا منقضی است.' })
  @ApiResponse({ status: 403, description: 'نقش حساب اجازه درخواست فروشندگی ندارد.' })
  saveDraft(@GetUser('sub') userId: string, @Body() dto: SaveSellerApplicationDto) {
    return this.service.saveDraft(userId, dto);
  }

  @Get('me/seller-applications')
  @Roles(SellerApplicationUserRole.USER, SellerApplicationUserRole.CUSTOMER)
  @ApiOperation({ summary: 'فهرست درخواست‌های فروشندگی من', description: 'درخواست متعلق به کاربر جاری را برمی‌گرداند؛ درخواست فعال و سوابق تاریخی کاربر را برمی‌گرداند. رکوردهای CANCELLED_BY_APPLICANT برای نمایش تاریخچه باقی می‌مانند. اطلاعات audit داخلی و کلیدهای ذخیره‌سازی اسناد افشا نمی‌شوند.' })
  @ApiResponse({ status: 200, description: 'فهرست درخواست‌ها.' })
  myApplications(@GetUser('sub') userId: string) {
    return this.service.myApplications(userId);
  }

  @Get('me/seller-applications/:applicationId')
  @Roles(SellerApplicationUserRole.USER, SellerApplicationUserRole.CUSTOMER)
  @ApiOperation({ summary: 'جزئیات درخواست خودم', description: 'جزئیات درخواست متعلق به کاربر جاری را برمی‌گرداند؛ دسترسی به درخواست کاربران دیگر ممکن نیست.' })
  @ApiParam({ name: 'applicationId', description: 'شناسه MongoDB درخواست' })
  @ApiResponse({ status: 200, description: 'جزئیات درخواست.' })
  @ApiResponse({ status: 404, description: 'درخواست یافت نشد یا متعلق به کاربر جاری نیست.' })
  getMyApplication(@GetUser('sub') userId: string, @Param('applicationId') id: string) {
    return this.service.getMyApplication(userId, id);
  }

  @Delete('me/seller-applications/:applicationId')
  @Roles(SellerApplicationUserRole.USER, SellerApplicationUserRole.CUSTOMER)
  @ApiOperation({
    summary: 'لغو درخواست فروشندگی توسط متقاضی',
    description: 'فقط مالک درخواست می‌تواند آن را لغو کند. DRAFT بدون تاریخچه کسب‌وکاری حذف می‌شود؛ اگر فایل خصوصی داشته باشد ابتدا پاک‌سازی رمزنگاری‌شده در outbox ثبت و سپس رکورد حذف می‌شود. پس از ارسال، اطلاعات حساس پاک‌سازی و فقط رکورد حداقلی با وضعیت CANCELLED_BY_APPLICANT برای تاریخچه مدیریتی نگهداری می‌شود. درخواست REJECTED قابل لغو/حذف توسط متقاضی نیست.',
  })
  @ApiParam({ name: 'applicationId', description: 'شناسه درخواست متعلق به کاربر جاری' })
  @ApiResponse({ status: 200, description: 'پیش‌نویس حذف شد/در صف پاک‌سازی قرار گرفت یا درخواست ارسال‌شده لغو شد.' })
  @ApiResponse({ status: 403, description: 'فقط متقاضی مالک و نقش USER/CUSTOMER مجاز است.' })
  @ApiResponse({ status: 404, description: 'درخواست متعلق به کاربر جاری نیست یا وجود ندارد.' })
  @ApiResponse({ status: 409, description: 'درخواست ردشده/تکمیل‌شده است یا وضعیت آن هم‌زمان تغییر کرده است.' })
  @ApiResponse({ status: 429, description: 'تعداد درخواست‌های لغو از حد مجاز بیشتر است.' })
  cancelMyApplication(@GetUser('sub') userId: string, @Param('applicationId') id: string) {
    return this.service.cancelMyApplication(userId, id);
  }

  @Patch('me/seller-applications/:applicationId')
  @Roles(SellerApplicationUserRole.USER, SellerApplicationUserRole.CUSTOMER)
  @ApiOperation({ summary: 'ویرایش پیش‌نویس درخواست', description: 'فقط در وضعیت‌های DRAFT، CONTACT_VERIFICATION_PENDING و CHANGES_REQUESTED قابل استفاده است. profile به‌صورت merge سطح اول ذخیره می‌شود؛ مدارک باید از endpoint مستقل اسناد مدیریت شوند.' })
  @ApiParam({ name: 'applicationId', description: 'شناسه درخواست' })
  @ApiResponse({ status: 200, description: 'پیش‌نویس به‌روزرسانی شد.' })
  @ApiResponse({ status: 409, description: 'وضعیت درخواست اجازه ویرایش نمی‌دهد.' })
  updateDraft(@GetUser('sub') userId: string, @Param('applicationId') id: string, @Body() dto: SaveSellerApplicationDto) {
    return this.service.updateDraft(userId, id, dto);
  }

  @Post('me/seller-applications/:applicationId/contact-otp')
  @Roles(SellerApplicationUserRole.USER, SellerApplicationUserRole.CUSTOMER)
  @ApiOperation({ summary: 'ارسال کد تأیید کانال تماس', description: 'کد یک‌بارمصرف ۶ رقمی را به کانال تماس ثبت‌شده کاربر ارسال می‌کند. اگر channel ارسال نشود اولویت سرور اعمال می‌شود؛ challenge پنج دقیقه اعتبار دارد و حداکثر پنج تلاش مجاز است.' })
  @ApiParam({ name: 'applicationId', description: 'شناسه درخواست' })
  @ApiResponse({ status: 201, description: 'شناسه challenge، کانال انتخاب‌شده و مدت اعتبار.' })
  @ApiResponse({ status: 400, description: 'کانال تماس معتبر/در دسترس نیست.' })
  @ApiResponse({ status: 429, description: 'محدودیت نرخ درخواست.' })
  requestContactOtp(@GetUser('sub') userId: string, @Param('applicationId') id: string, @Body() dto: RequestSellerContactOtpDto) {
    return this.service.requestContactOtp(userId, id, dto.channel);
  }

  @Post('me/seller-applications/:applicationId/submit')
  @Roles(SellerApplicationUserRole.USER, SellerApplicationUserRole.CUSTOMER)
  @ApiOperation({ summary: 'ارسال نهایی درخواست برای بررسی', description: 'با مصرف challenge و OTP معتبر، درخواست دارای profile را از حالت پیش‌نویس به PENDING_REVIEW می‌برد. OTP یک‌بارمصرف است.' })
  @ApiParam({ name: 'applicationId', description: 'شناسه درخواست' })
  @ApiResponse({ status: 201, description: 'درخواست برای بررسی ارسال شد.' })
  @ApiResponse({ status: 401, description: 'OTP نامعتبر، منقضی یا مصرف‌شده است.' })
  @ApiResponse({ status: 409, description: 'وضعیت درخواست اجازه ارسال ندارد.' })
  submit(@GetUser('sub') userId: string, @Param('applicationId') id: string, @Body() dto: VerifySellerContactDto) {
    return this.service.submit(userId, id, dto.requestId, dto.code);
  }

  @Get('me/seller-activation')
  @Roles(SellerApplicationUserRole.USER, SellerApplicationUserRole.CUSTOMER, SellerApplicationUserRole.SELLER)
  @ApiOperation({ summary: 'وضعیت فعال‌سازی فروشندگی من', description: 'وضعیت مرحله سوم را نمایش می‌دهد. تأیید مدیر به‌تنهایی نقش کاربر را تغییر نمی‌دهد؛ فعال‌سازی باید حداکثر طی ۱۵ روز تکمیل شود.' })
  @ApiResponse({ status: 200, description: 'وضعیت، زمان انقضا و زمان تأیید؛ یا NOT_AVAILABLE.' })
  activationStatus(@GetUser('sub') userId: string) {
    return this.service.activationStatus(userId);
  }

  @Post('me/seller-activation/request-otp')
  @Roles(SellerApplicationUserRole.USER, SellerApplicationUserRole.CUSTOMER)
  @ApiOperation({
    summary: 'درخواست OTP برای فعال‌سازی فروشندگی',
    description: 'فقط برای درخواست تأییدشده و منقضی‌نشده کد شش‌رقمی یک‌بارمصرف را به کانال تماس ثبت‌شده ارسال می‌کند. applicationId از کاربر دریافت نمی‌شود؛ درخواست فعال‌سازی معتبر از حساب جاری پیدا می‌شود.',
  })
  @ApiResponse({ status: 201, description: 'requestId، کانال ارسال و مدت اعتبار challenge.' })
  @ApiResponse({ status: 404, description: 'درخواست تأییدشده‌ای برای فعال‌سازی وجود ندارد.' })
  @ApiResponse({ status: 409, description: 'مهلت فعال‌سازی تمام شده یا درخواست قابل فعال‌سازی نیست.' })
  @ApiResponse({ status: 429, description: 'محدودیت نرخ درخواست OTP.' })
  requestActivationOtp(
    @GetUser('sub') userId: string,
    @Body() dto?: RequestSellerContactOtpDto,
  ) {
    return this.service.requestActivationOtp(userId, dto?.channel);
  }

  @Post('me/seller-activation/complete')
  @Roles(SellerApplicationUserRole.USER, SellerApplicationUserRole.CUSTOMER)
  @ApiOperation({ summary: 'تکمیل فعال‌سازی و ارتقای حساب به SELLER', description: 'نیازمند درخواست تأییدشده و منقضی‌نشده، OTP مرحله فعال‌سازی و پذیرش شرایط است. username/password جدید در همین مرحله ثبت می‌شوند؛ توکن دسترسی جدید صادر می‌شود.' })
  @ApiResponse({ status: 201, description: 'حساب به SELLER ارتقا یافت و accessToken جدید صادر شد.' })
  @ApiResponse({ status: 401, description: 'OTP نامعتبر یا منقضی است.' })
  @ApiResponse({ status: 409, description: 'مهلت ۱۵ روزه تمام شده یا فعال‌سازی هم‌زمان در حال اجراست.' })
  completeActivation(@GetUser('sub') userId: string, @Body() dto: CompleteSellerActivationDto) {
    return this.service.completeActivation(userId, dto);
  }

  @Post('me/seller-activation/decline')
  @Roles(SellerApplicationUserRole.USER, SellerApplicationUserRole.CUSTOMER)
  @ApiOperation({ summary: 'انصراف از فعال‌سازی فروشندگی', description: 'درخواست تأییدشده را به DECLINED منتقل می‌کند. کاربر همچنان USER/CUSTOMER باقی می‌ماند؛ تا زمانی که رکورد درخواست قبلی در دیتابیس وجود دارد، ثبت درخواست جدید مجاز نیست.' })
  @ApiResponse({ status: 201, description: 'فعال‌سازی لغو شد.' })
  @ApiResponse({ status: 404, description: 'درخواست فعال‌سازی معتبری وجود ندارد.' })
  declineActivation(@GetUser('sub') userId: string) {
    return this.service.declineActivation(userId);
  }

  @Get('operations/seller-applications')
  @Roles(SellerApplicationUserRole.ADMIN, SellerApplicationUserRole.SUPPORT, SellerApplicationUserRole.BOT)
  @ApiOperation({
    summary: 'پیگیری وضعیت درخواست فروشندگی',
    description: 'نمای عملیاتی حداقلی برای ADMIN سطح TRAINEE/STANDARD، SUPPORT و BOT. فقط نام متقاضی، کد ملی، شماره تماس، وضعیت و زمان‌ها برمی‌گردد؛ اطلاعات پروفایل، مدارک، یادداشت‌ها، audit و پیش‌نویس‌ها در این endpoint قابل مشاهده نیستند.',
  })
  @ApiQuery({ name: 'status', required: false, enum: SellerApplicationStatus, description: 'فیلتر وضعیت؛ DRAFT هرگز نمایش داده نمی‌شود.' })
  @ApiQuery({ name: 'q', required: false, example: '09120000001', description: 'جست‌وجوی نام کاربری، نام کامل، شماره تماس، ایمیل، کد ملی و نام کسب‌وکار؛ حداکثر ۱۰۰ نویسه.' })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'limit', required: false, type: Number, example: 25, description: 'حداکثر ۱۰۰ مورد در هر صفحه.' })
  @ApiResponse({ status: 200, description: 'فهرست حداقلی درخواست‌ها برای پیگیری پشتیبانی.' })
  @ApiResponse({ status: 403, description: 'سطح دسترسی برای مشاهده این نمای عملیاتی مجاز نیست.' })
  operationalTrackingList(
    @GetUser('sub') actorId: string,
    @Query('status') status?: SellerApplicationStatus,
    @Query('q') search?: string,
    @Query('page', new ParseIntPipe({ optional: true })) page = 1,
    @Query('limit', new ParseIntPipe({ optional: true })) limit = 25,
  ) {
    return this.service.operationalTrackingList(actorId, status, page, limit, search);
  }

  @Get('admin/seller-applications')
  @Roles(SellerApplicationUserRole.ADMIN, SellerApplicationUserRole.DEVELOPER)
  @ApiOperation({ summary: 'فهرست درخواست‌ها برای پنل مدیریت', description: 'ADMIN/DEVELOPER. پیش‌نویس DRAFT فقط برای DEVELOPER قابل مشاهده است؛ ADMIN فقط درخواست‌های غیرپیش‌نویس را می‌بیند. امکان فیلتر وضعیت و صفحه‌بندی دارد.' })
  @ApiQuery({ name: 'status', required: false, enum: SellerApplicationStatus, description: 'فیلتر وضعیت چرخه درخواست' })
  @ApiQuery({ name: 'q', required: false, example: 'sample_user', description: 'جست‌وجوی نام کاربری، نام کامل، شماره تماس، ایمیل، کد ملی و نام کسب‌وکار؛ حداکثر ۱۰۰ نویسه.' })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1, description: 'شماره صفحه؛ از ۱ شروع می‌شود.' })
  @ApiQuery({ name: 'limit', required: false, type: Number, example: 25, description: 'تعداد در صفحه؛ حداکثر ۱۰۰.' })
  @ApiResponse({ status: 200, description: 'items، total، page، limit و pages.' })
  adminList(@GetUser('sub') actorId: string, @Query('status') status?: SellerApplicationStatus, @Query('q') search?: string, @Query('page', new ParseIntPipe({ optional: true })) page = 1, @Query('limit', new ParseIntPipe({ optional: true })) limit = 25) {
    return this.service.adminList(actorId, status, Math.max(1, page), Math.max(1, limit), search);
  }

  @Get('admin/seller-applications/reviewers')
  @Roles(SellerApplicationUserRole.ADMIN, SellerApplicationUserRole.DEVELOPER)
  @ApiOperation({ summary: 'فهرست بررسی‌کنندگان مجاز', description: 'فقط حساب‌های ACTIVE با نقش DEVELOPER یا ADMIN سطح HIGH_ACCESS/OWNER را برای انتخاب در تخصیص نمایش می‌دهد.' })
  eligibleReviewers(@GetUser('sub') actorId: string) {
    return this.service.eligibleReviewers(actorId);
  }

  @Get('admin/seller-applications/queue')
  @Roles(SellerApplicationUserRole.ADMIN, SellerApplicationUserRole.DEVELOPER)
  @ApiOperation({ summary: 'صف بررسی و تخصیص درخواست‌ها', description: 'فقط مدیران HIGH_ACCESS/OWNER و DEVELOPER. صف شامل درخواست‌های PENDING_REVIEW و IN_REVIEW است و امکان فیلتر مسئول، بدون مسئول، وضعیت تأخیر، نوع کسب‌وکار، بازه ارسال و جست‌وجو دارد.' })
  @ApiQuery({ name: 'status', required: false, enum: [SellerApplicationStatus.PENDING_REVIEW, SellerApplicationStatus.IN_REVIEW] })
  @ApiQuery({ name: 'reviewerId', required: false })
  @ApiQuery({ name: 'unassigned', required: false, type: Boolean })
  @ApiQuery({ name: 'overdue', required: false, type: Boolean })
  @ApiQuery({ name: 'businessType', required: false, enum: SellerBusinessType })
  @ApiQuery({ name: 'from', required: false, description: 'ISO date for submittedAt lower bound' })
  @ApiQuery({ name: 'to', required: false, description: 'ISO date for submittedAt upper bound' })
  @ApiQuery({ name: 'q', required: false })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  reviewQueue(
    @GetUser('sub') actorId: string,
    @Query('status') status?: SellerApplicationStatus,
    @Query('reviewerId') reviewerId?: string,
    @Query('unassigned') unassigned?: string,
    @Query('overdue') overdue?: string,
    @Query('businessType') businessType?: SellerBusinessType,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('q') q?: string,
    @Query('page', new ParseIntPipe({ optional: true })) page = 1,
    @Query('limit', new ParseIntPipe({ optional: true })) limit = 25,
  ) {
    return this.service.reviewQueue(actorId, {
      ...(status !== undefined ? { status } : {}),
      ...(reviewerId !== undefined ? { reviewerId } : {}),
      unassigned: unassigned === 'true',
      overdue: overdue === 'true',
      ...(businessType !== undefined ? { businessType } : {}),
      ...(from !== undefined ? { from } : {}),
      ...(to !== undefined ? { to } : {}),
      ...(q !== undefined ? { q } : {}),
      page,
      limit,
    });
  }

  @Get('admin/seller-applications/reviewer-performance')
  @Roles(SellerApplicationUserRole.ADMIN, SellerApplicationUserRole.DEVELOPER)
  @ApiOperation({ summary: 'گزارش عملکرد بررسی‌کنندگان', description: 'تعداد تخصیص‌ها، بررسی‌های نهایی، تأیید، رد، درخواست اصلاح و میانگین زمان بررسی را در بازه زمانی برمی‌گرداند.' })
  @ApiQuery({ name: 'from', required: false, description: 'ISO date; default is 30 days ago' })
  @ApiQuery({ name: 'to', required: false, description: 'ISO date; default is now' })
  reviewerPerformance(@GetUser('sub') actorId: string, @Query('from') from?: string, @Query('to') to?: string) {
    return this.service.reviewerPerformance(actorId, from, to);
  }

  @Get('admin/seller-applications/alerts')
  @Roles(SellerApplicationUserRole.ADMIN, SellerApplicationUserRole.DEVELOPER)
  @ApiOperation({ summary: 'هشدار درخواست‌های معطل‌مانده', description: 'آستانه پیش‌فرض: ۲۴ ساعت در صف بررسی، ۴۸ ساعت در حال بررسی و ۷۲ ساعت منتظر اصلاح متقاضی. آستانه‌ها برحسب ساعت قابل تنظیم‌اند.' })
  @ApiQuery({ name: 'pendingHours', required: false, type: Number })
  @ApiQuery({ name: 'inReviewHours', required: false, type: Number })
  @ApiQuery({ name: 'changesRequestedHours', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  reviewAlerts(
    @GetUser('sub') actorId: string,
    @Query('pendingHours', new ParseIntPipe({ optional: true })) pendingHours = 24,
    @Query('inReviewHours', new ParseIntPipe({ optional: true })) inReviewHours = 48,
    @Query('changesRequestedHours', new ParseIntPipe({ optional: true })) changesRequestedHours = 72,
    @Query('limit', new ParseIntPipe({ optional: true })) limit = 100,
  ) {
    return this.service.reviewAlerts(actorId, pendingHours, inReviewHours, changesRequestedHours, limit);
  }

  @Post('admin/seller-applications/:applicationId/assign')
  @Roles(SellerApplicationUserRole.ADMIN, SellerApplicationUserRole.DEVELOPER)
  @ApiOperation({ summary: 'تخصیص یا واگذاری مجدد Reviewer', description: 'فقط به ADMIN سطح HIGH_ACCESS/OWNER یا DEVELOPER تخصیص داده می‌شود. تصاحب یا واگذاری مجدد درخواست در حال بررسی توسط DEVELOPER کنترل می‌شود.' })
  @ApiParam({ name: 'applicationId' })
  assignReviewer(@GetUser('sub') actorId: string, @Param('applicationId') id: string, @Body() dto: AssignSellerApplicationReviewerDto) {
    return this.service.assignReview(actorId, id, dto.reviewerId);
  }

  @Post('admin/seller-applications/:applicationId/events/:eventId/replay')
  @HttpCode(HttpStatus.OK)
  @Roles(SellerApplicationUserRole.ADMIN, SellerApplicationUserRole.DEVELOPER)
  @ApiOperation({
    summary: 'Replay کنترل‌شدهٔ Domain Event ناموفق',
    description: 'فقط Event با وضعیت FAILED قابل Replay است. Claim اتمیک MongoDB مانع Replay هم‌زمان می‌شود؛ eventId ثابت می‌ماند و تاریخچه تلاش‌ها ثبت می‌شود. این عملیات at-least-once است و Consumer همچنان باید Inbox یکتا بر اساس eventId داشته باشد.',
  })
  @ApiParam({ name: 'applicationId' })
  @ApiParam({ name: 'eventId', description: 'شناسه پایدار Event؛ در Replay تغییر نمی‌کند.' })
  replayDomainEvent(
    @GetUser('sub') actorId: string,
    @Param('applicationId') applicationId: string,
    @Param('eventId') eventId: string,
  ) {
    return this.service.replayDomainEvent(actorId, applicationId, eventId);
  }

  @Get('admin/seller-applications/:applicationId')
  @Roles(SellerApplicationUserRole.ADMIN, SellerApplicationUserRole.DEVELOPER)
  @ApiOperation({ summary: 'جزئیات مدیریتی درخواست', description: 'اطلاعات درخواست به‌همراه audit trail مدیریتی را نمایش می‌دهد. DRAFT برای ADMIN مخفی است و فقط DEVELOPER به آن دسترسی دارد. محتوای فایل خصوصی از endpoint دانلود مجزا دریافت می‌شود.' })
  @ApiParam({ name: 'applicationId', description: 'شناسه درخواست' })
  @ApiResponse({ status: 200, description: 'جزئیات مدیریتی و audit trail.' })
  adminDetail(@GetUser('sub') actorId: string, @Param('applicationId') id: string) {
    return this.service.adminDetail(actorId, id);
  }

  @Get('admin/seller-applications/:applicationId/history')
  @Roles(SellerApplicationUserRole.ADMIN, SellerApplicationUserRole.DEVELOPER)
  @ApiOperation({ summary: 'تاریخچه کامل رویدادها و دسترسی‌های حساس', description: 'تاریخچه تغییر وضعیت، تخصیص و تصمیم‌ها را همراه با ثبت مشاهده/دانلود اطلاعات حساس نمایش می‌دهد. اطلاعات هویتی و محتوای مدارک در رویدادها بازگردانده نمی‌شود.' })
  @ApiParam({ name: 'applicationId' })
  @ApiQuery({ name: 'limit', required: false, type: Number, description: 'حداکثر ۵۰۰ رویداد از هر منبع' })
  @ApiQuery({ name: 'offset', required: false, type: Number, description: 'تعداد رویدادهایی که از ابتدای جدیدترین‌ها رد می‌شوند' })
  applicationHistory(
    @GetUser('sub') actorId: string,
    @Param('applicationId') id: string,
    @Query('limit', new ParseIntPipe({ optional: true })) limit = 200,
    @Query('offset', new ParseIntPipe({ optional: true })) offset = 0,
  ) {
    return this.service.adminHistory(actorId, id, limit, offset);
  }

  @Post('admin/seller-applications/:applicationId/review')
  @Roles(SellerApplicationUserRole.ADMIN, SellerApplicationUserRole.DEVELOPER)
  @ApiOperation({ summary: 'دریافت مسئولیت بررسی درخواست', description: 'درخواست قابل بررسی را به IN_REVIEW منتقل و شناسه مدیر بررسی‌کننده را ثبت می‌کند.' })
  @ApiParam({ name: 'applicationId', description: 'شناسه درخواست' })
  @ApiResponse({ status: 201, description: 'درخواست وارد مرحله بررسی شد.' })
  @ApiResponse({ status: 409, description: 'وضعیت فعلی قابل بررسی نیست.' })
  assignReview(@GetUser('sub') actorId: string, @Param('applicationId') id: string) {
    return this.service.assignReview(actorId, id);
  }

  @Post('admin/seller-applications/:applicationId/request-changes')
  @Roles(SellerApplicationUserRole.ADMIN, SellerApplicationUserRole.DEVELOPER)
  @ApiOperation({ summary: 'بازگرداندن درخواست برای اصلاح', description: 'درخواست PENDING_REVIEW/IN_REVIEW را به CHANGES_REQUESTED می‌برد. دلیل اصلاح برای متقاضی ذخیره می‌شود.' })
  @ApiParam({ name: 'applicationId', description: 'شناسه درخواست' })
  @ApiResponse({ status: 201, description: 'درخواست برای اصلاح برگشت داده شد.' })
  @ApiResponse({ status: 409, description: 'وضعیت فعلی اجازه این تصمیم را نمی‌دهد.' })
  requestChanges(@GetUser('sub') actorId: string, @Param('applicationId') id: string, @Body() dto: SellerApplicationDecisionDto) {
    return this.service.requestChanges(actorId, id, dto);
  }

  @Post('admin/seller-applications/:applicationId/approve')
  @Roles(SellerApplicationUserRole.ADMIN, SellerApplicationUserRole.DEVELOPER)
  @ApiOperation({ summary: 'تأیید درخواست و بازکردن پنجره فعال‌سازی', description: 'درخواست را APPROVED_ACTIVATION_PENDING می‌کند و ۱۵ روز برای تکمیل فعال‌سازی فرصت می‌دهد. نقش کاربر در این مرحله تغییر نمی‌کند.' })
  @ApiParam({ name: 'applicationId', description: 'شناسه درخواست' })
  @ApiResponse({ status: 201, description: 'درخواست تأیید شد و رویداد اطلاع‌رسانی به outbox پایدار افزوده شد؛ تحویل توسط worker و با retry انجام می‌شود.' })
  @ApiResponse({ status: 409, description: 'درخواست در وضعیت قابل تأیید نیست.' })
  approve(@GetUser('sub') actorId: string, @Param('applicationId') id: string, @Body() dto: SellerApplicationDecisionDto) {
    return this.service.approve(actorId, id, dto);
  }

  @Delete('admin/seller-applications/:applicationId')
  @Roles(SellerApplicationUserRole.ADMIN, SellerApplicationUserRole.DEVELOPER)
  @ApiOperation({
    summary: 'درخواست مجدد فروشندگی را برای متقاضی آزاد کن',
    description: 'فقط ADMIN سطح HIGH_ACCESS/OWNER یا DEVELOPER. فقط درخواست REJECTED قابل حذف است. ابتدا پیام امکان ثبت مجدد همراه دلیل رد قبلی در outbox پایدار قرار می‌گیرد؛ پس از تحویل پیام، رکورد حذف می‌شود تا کاربر بتواند دوباره درخواست دهد.',
  })
  @ApiParam({ name: 'applicationId', description: 'شناسه درخواست ردشده' })
  @ApiResponse({ status: 202, description: 'پیام ثبت شد؛ پس از تحویل پیام، رکورد حذف خواهد شد.' })
  @ApiResponse({ status: 409, description: 'درخواست ردشده نیست یا آزادسازی قبلاً آغاز شده است.' })
  releaseRejectedApplication(@GetUser('sub') actorId: string, @Param('applicationId') id: string) {
    return this.service.releaseRejectedApplication(actorId, id);
  }

  @Post('admin/seller-applications/:applicationId/reject')
  @Roles(SellerApplicationUserRole.ADMIN, SellerApplicationUserRole.DEVELOPER)
  @ApiOperation({ summary: 'رد درخواست فروشندگی', description: 'درخواست را REJECTED می‌کند، اطلاعات پروفایل و تماس تأییدشده و ارجاعات مدارک را پاک می‌کند؛ رکورد حداقلی و audit تصمیم برای جلوگیری از درخواست تکراری باقی می‌ماند. اطلاع‌رسانی از طریق outbox با retry انجام می‌شود.' })
  @ApiParam({ name: 'applicationId', description: 'شناسه درخواست' })
  @ApiResponse({ status: 201, description: 'درخواست رد شد؛ اطلاعات پروفایل و تماس پاک شد و اطلاع‌رسانی در outbox قرار گرفت.' })
  @ApiResponse({ status: 409, description: 'درخواست در وضعیت قابل رد نیست.' })
  reject(@GetUser('sub') actorId: string, @Param('applicationId') id: string, @Body() dto: SellerApplicationDecisionDto) {
    return this.service.reject(actorId, id, dto);
  }
}

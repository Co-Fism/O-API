import { Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { INotificationProvider } from '../../Domain/Interfaces/INotificationProvider.js';
import { NotificationChannel } from '../../Domain/Enums/NotificationChannel.enum.js';
import { StructuredLogService } from '../../../../Shared/Monitoring/StructuredLog.service.js';

@Injectable()
class NotificationService {
    private readonly logger = new Logger(NotificationService.name);

    constructor(
        @Inject('INotificationProvider')
        private readonly provider: INotificationProvider,
        private readonly structuredLogs: StructuredLogService,
    ) {}

    async sendEmail(to: string, subject: string, body: string): Promise<void> {
        try {
            await this.provider.sendEmail(to, subject, body);
            this.logger.log(`[${NotificationChannel.EMAIL}] Message delivered to provider.`);
        } catch {
            void this.structuredLogs.record('external', 'error', 'notification.email.failed', { channel: 'email' }, 'Email provider delivery failed');
            this.logger.error(`[${NotificationChannel.EMAIL}] Delivery failed.`);
        }
    }

    async sendSms(to: string, message: string): Promise<void> {
        try {
            await this.provider.sendSms(to, message);
            this.logger.log(`[${NotificationChannel.SMS}] Message delivered to provider.`);
        } catch {
            void this.structuredLogs.record('external', 'error', 'notification.sms.failed', { channel: 'sms' }, 'SMS provider delivery failed');
            this.logger.error(`[${NotificationChannel.SMS}] Delivery failed.`);
        }
    }

    // Security-sensitive OTP delivery must fail closed when the provider fails.
    async sendEmailStrict(to: string, subject: string, body: string): Promise<void> {
        try {
            await this.provider.sendEmail(to, subject, body);
            this.logger.log(`[${NotificationChannel.EMAIL}] Security message delivered to provider.`);
        } catch {
            void this.structuredLogs.record('external', 'error', 'notification.email.security_delivery_failed', { channel: 'email' }, 'Security email delivery failed').catch(() => undefined);
            this.logger.error(`[${NotificationChannel.EMAIL}] Security message delivery failed.`);
            throw new ServiceUnavailableException('Notification provider is temporarily unavailable.');
        }
    }

    async sendSmsStrict(to: string, message: string): Promise<void> {
        try {
            await this.provider.sendSms(to, message);
            this.logger.log(`[${NotificationChannel.SMS}] Security message delivered to provider.`);
        } catch {
            void this.structuredLogs.record('external', 'error', 'notification.sms.security_delivery_failed', { channel: 'sms' }, 'Security SMS delivery failed').catch(() => undefined);
            this.logger.error(`[${NotificationChannel.SMS}] Security message delivery failed.`);
            throw new ServiceUnavailableException('Notification provider is temporarily unavailable.');
        }
    }
}
export { NotificationService };

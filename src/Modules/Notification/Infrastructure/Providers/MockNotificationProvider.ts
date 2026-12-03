import { Injectable, Logger } from '@nestjs/common';
import { INotificationProvider } from '../../Domain/Interfaces/INotificationProvider.js';

@Injectable()
class MockNotificationProvider implements INotificationProvider {
    private readonly logger = new Logger(MockNotificationProvider.name);
    private readonly exposeOtp = process.env.NODE_ENV === 'development'
        && process.env.DEV_LOG_OTP === 'true';

    async sendEmail(to: string, subject: string, body: string): Promise<void> {
        if (this.exposeOtp) {
            this.logger.warn(`[DEV OTP][EMAIL] to=${to} subject=${subject} body=${body}`);
            return;
        }
        // Never log recipient addresses, message bodies, or OTP values by default.
        this.logger.log('[MOCK EMAIL] Message accepted by development adapter.');
    }

    async sendSms(to: string, message: string): Promise<void> {
        if (this.exposeOtp) {
            this.logger.warn(`[DEV OTP][SMS] to=${to} message=${message}`);
            return;
        }
        this.logger.log('[MOCK SMS] Message accepted by development adapter.');
    }
}
export { MockNotificationProvider };

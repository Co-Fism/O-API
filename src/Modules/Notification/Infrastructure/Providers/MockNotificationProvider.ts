import { Injectable, Logger } from '@nestjs/common';
import { INotificationProvider } from '../../Domain/Interfaces/INotificationProvider.js';

@Injectable()
class MockNotificationProvider implements INotificationProvider {
    private readonly logger = new Logger(MockNotificationProvider.name);

    async sendEmail(_to: string, _subject: string, _body: string): Promise<void> {
        // Never log recipient addresses, message bodies, or OTP values.
        this.logger.log('[MOCK EMAIL] Message accepted by development adapter.');
    }

    async sendSms(_to: string, _message: string): Promise<void> {
        this.logger.log('[MOCK SMS] Message accepted by development adapter.');
    }
}
export { MockNotificationProvider };

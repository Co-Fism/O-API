import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UserRegisteredHandler } from './Application/Handlers/UserRegistered.handler.js';
import { MockNotificationProvider } from './Infrastructure/Providers/MockNotificationProvider.js';
import { SmtpNotificationProvider } from './Infrastructure/Providers/SmtpNotificationProvider.js';
import { NotificationService } from './Application/Services/Notification.service.js';
import { PaymentSucceededHandler } from './Application/Handlers/PaymentSucceeded.handler.js';

@Module({
    providers: [
        NotificationService,
        UserRegisteredHandler,
        PaymentSucceededHandler,
        {
            provide: 'INotificationProvider',
            inject: [ConfigService],
            useFactory: (config: ConfigService) => {
                const provider = config.get<string>('NOTIFICATION_PROVIDER', 'mock');
                if (provider === 'smtp' || provider === 'brevo-smtp') {
                    return new SmtpNotificationProvider(config);
                }
                return new MockNotificationProvider();
            },
        },
    ],
    exports: [NotificationService],
})
export class NotificationModule {}

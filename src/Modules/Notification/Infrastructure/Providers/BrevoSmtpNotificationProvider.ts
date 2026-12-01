import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import nodemailer from 'nodemailer';
import { INotificationProvider } from '../../Domain/Interfaces/INotificationProvider.js';
import { MockNotificationProvider } from './MockNotificationProvider.js';

@Injectable()
export class BrevoSmtpNotificationProvider implements INotificationProvider {
    private readonly transporter: ReturnType<typeof nodemailer.createTransport>;
    private readonly from: { name: string; address: string };
    private readonly smsFallback = new MockNotificationProvider();

    constructor(config: ConfigService) {
        const host = config.getOrThrow<string>('SMTP_HOST');
        const port = config.getOrThrow<number>('SMTP_PORT');
        const secure = config.getOrThrow<boolean>('SMTP_SECURE');
        const user = config.getOrThrow<string>('SMTP_USER');
        const pass = config.getOrThrow<string>('SMTP_PASS');

        this.from = {
            name: config.get<string>('SMTP_FROM_NAME', 'O-API'),
            address: config.getOrThrow<string>('SMTP_FROM_EMAIL'),
        };

        this.transporter = nodemailer.createTransport({
            host,
            port,
            secure,
            requireTLS: config.get<boolean>('SMTP_REQUIRE_TLS', true),
            auth: { user, pass },
            connectionTimeout: config.get<number>('SMTP_CONNECTION_TIMEOUT_MS', 10000),
            greetingTimeout: config.get<number>('SMTP_GREETING_TIMEOUT_MS', 10000),
            socketTimeout: config.get<number>('SMTP_SOCKET_TIMEOUT_MS', 20000),
            tls: { minVersion: 'TLSv1.2' },
        });
    }

    async sendEmail(to: string, subject: string, body: string): Promise<void> {
        await this.transporter.sendMail({
            from: this.from,
            to,
            subject,
            text: body,
        });
    }

    // SMS remains on the existing mock adapter until a real SMS provider is configured.
    async sendSms(to: string, message: string): Promise<void> {
        await this.smsFallback.sendSms(to, message);
    }
}

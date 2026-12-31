import { Module } from '@nestjs/common';

/**
 * Central OTP platform composition root.
 *
 * Intentionally empty and intentionally NOT imported by AppModule yet.
 * Runtime providers, Gateway routes, PCCOTP policy providers and persistence
 * are introduced only after their contracts and failure semantics are accepted.
 * The legacy Auth/User OTP paths remain untouched during this foundation stage.
 */
@Module({})
export class OTPModule {}

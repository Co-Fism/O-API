import { Module } from '@nestjs/common';

/**
 * Specialized PCC owned by SellerApplication.
 * Its policy model is intentionally isolated from PCCUsers and Central PCC.
 */
@Module({})
export class PCCSellerApplicationModule {}

/**
 * Implement this port with the Offer/Inventory module.
 * It must reject deletion unless aggregate stock across every seller offer is exactly zero.
 * The implementation must serialize/check deletion against concurrent stock mutations.
 */
export interface IMasterProductDeletionPolicy {
    assertCanDeleteMasterProduct(masterProductId: string): Promise<void>;
}

export const MASTER_PRODUCT_DELETION_POLICY = 'MASTER_PRODUCT_DELETION_POLICY';

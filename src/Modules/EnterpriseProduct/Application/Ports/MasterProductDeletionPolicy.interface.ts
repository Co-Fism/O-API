/**
 * Implement this port through the core Products/Inventory domain.
 * It must reject deletion unless aggregate stock across every seller product/offer
 * linked to the master product is exactly zero.
 *
 * The implementation must make the zero-stock check and deletion reservation
 * atomic with respect to concurrent stock increases, decreases and new listings.
 * A plain check-then-delete is not sufficient.
 */
export interface IMasterProductDeletionPolicy {
    assertCanDeleteMasterProduct(masterProductId: string): Promise<void>;
}

export const MASTER_PRODUCT_DELETION_POLICY = 'MASTER_PRODUCT_DELETION_POLICY';

export type SellerEligibility = {
  readonly active: boolean;
  readonly onlinePayments: boolean;
  readonly credit: boolean;
  readonly pix: boolean;
};

/** A cobrança ainda precisa validar o meio escolhido pelo comprador. */
export function canReceiveOnlineCharges(seller: SellerEligibility): boolean {
  return (
    seller.active && seller.onlinePayments && (seller.credit || seller.pix)
  );
}

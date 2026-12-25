import { Module } from '@nestjs/common';
import { PaymentModule } from './payment/payment.module';
import { SellerModule } from './seller/seller.module';
import { WalletModule } from './wallet/wallet.module';

@Module({
  imports: [PaymentModule, SellerModule, WalletModule],
  exports: [PaymentModule, SellerModule, WalletModule],
})
export class ApplicationModule {}

import { Module } from '@nestjs/common';
import { FichaModule } from './ficha/ficha.module';
import { OrderModule } from './order/order.module';
import { SagaModule } from './saga/saga.module';

@Module({
  imports: [OrderModule, FichaModule, SagaModule],
  exports: [OrderModule, FichaModule, SagaModule],
})
export class ApplicationModule {}

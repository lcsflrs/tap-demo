import { Global, Module } from '@nestjs/common';
import { ShutdownCoordinator } from '../shutdown/shutdown-coordinator';
import { RabbitmqService } from './rabbitmq.service';

@Global()
@Module({
  providers: [RabbitmqService, ShutdownCoordinator],
  exports: [RabbitmqService, ShutdownCoordinator],
})
export class RabbitmqModule {}

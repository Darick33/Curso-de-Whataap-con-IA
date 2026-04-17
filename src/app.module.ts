import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { WhatsaapService } from './whatsaap/whatsaap.service';
import { AgentModule } from './agent/agent.module';

@Module({
  imports: [AgentModule],
  controllers: [AppController],
  providers: [AppService, WhatsaapService],
})
export class AppModule {}

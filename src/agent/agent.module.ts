import { Module } from '@nestjs/common';
import { AgentController } from './agent.controller';
import { AgentService } from './agent.service';
import { SalesPokemonSubagentService } from './sales-pokemon.subagent.service';
import { WeatherSubagentService } from './weather.subagent.service';
import { ProductsSubagentService } from './products.subagent.service';

@Module({
  controllers: [AgentController],
  providers: [AgentService, SalesPokemonSubagentService, WeatherSubagentService, ProductsSubagentService],
  exports: [AgentService],
})
export class AgentModule {}

import { BadRequestException, Body, Controller, Post } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AgentService } from './agent.service';

@ApiTags('Agent')
@Controller('agent')
export class AgentController {
  constructor(private readonly agentService: AgentService) {}

  @Post('run')
  @ApiOperation({ summary: 'Ejecutar el orquestador de IA' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string', example: 'Cuanto es 35 + 12?' },
      },
    },
  })
  async runAgent(@Body() body: { query: string }) {
    const { query } = body;

    if (!query) {
      throw new BadRequestException('Debes enviar query');
    }

    const response = await this.agentService.run(query);
    return { ok: true, response };
  }
}
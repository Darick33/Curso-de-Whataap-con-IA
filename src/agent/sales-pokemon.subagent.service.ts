import { Injectable, Logger } from '@nestjs/common';
import { ChatGoogleGenerativeAI } from '@langchain/google-genai';
import { HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages';
import { tool } from '@langchain/core/tools';
import { z } from 'zod';

@Injectable()
export class SalesPokemonSubagentService {
  // Subagente especializado: convierte datos tecnicos de Pokemon en argumentos de venta.
  private readonly logger = new Logger(SalesPokemonSubagentService.name);
  private readonly modelTimeoutMs = 12000;
  private model: ChatGoogleGenerativeAI | null = null;

  constructor() {
    // Prioriza key de subagente de productos para separar costos y permisos.
    const apiKey =
      process.env.AGENT_PRODUCTS_API_KEY ||
      process.env.AGENT_ORCHESTRATOR_API_KEY ||
      process.env.GOOGLE_API_KEY;

    if (!apiKey) {
      this.logger.warn('No hay API key para sales-pokemon subagent. Se usara fallback de texto.');
      return;
    }

    // Modelo con algo de creatividad para pitches mas naturales (temperature 0.4).
    this.model = new ChatGoogleGenerativeAI({
      apiKey,
      model: 'gemini-2.5-flash',
      temperature: 0.4,
    });
  }

  async getPokemonSalesContext(pokemonName: string): Promise<string> {
    const normalizedName = pokemonName.trim().toLowerCase();

    if (!normalizedName) {
      return 'No recibi el nombre del Pokemon.';
    }

    if (!this.model) {
      return 'No tengo API key configurada para generar analisis.';
    }

    // --- HERRAMIENTA 1: consulta a la API oficial de Pokemon ---
    // El LLM la usa para obtener los datos tecnicos (stats, tipos, etc.)
    const consultarPokeApiTool = tool(
      async ({ pokemonId }) => {
        try {
          const res = await fetch(`https://pokeapi.co/api/v2/pokemon/${encodeURIComponent(pokemonId)}`);
          if (!res.ok) return `No encontre informacion para ${pokemonId} en PokeAPI.`;
          const data = await res.json();
          const hp = Number(data.stats?.find((s: any) => s.stat?.name === 'hp')?.base_stat ?? 0);
          const attack = Number(data.stats?.find((s: any) => s.stat?.name === 'attack')?.base_stat ?? 0);
          const defense = Number(data.stats?.find((s: any) => s.stat?.name === 'defense')?.base_stat ?? 0);
          const speed = Number(data.stats?.find((s: any) => s.stat?.name === 'speed')?.base_stat ?? 0);
          const types = (data.types ?? []).map((t: any) => t.type?.name).filter(Boolean).join(', ');
          return `Nombre: ${data.name}, Tipos: ${types || 'N/A'}, HP: ${hp}, Ataque: ${attack}, Defensa: ${defense}, Velocidad: ${speed}`;
        } catch {
          return `No pude consultar PokeAPI para ${pokemonId}.`;
        }
      },
      {
        name: 'consultar_pokeapi',
        description: 'Usala para obtener las estadisticas tecnicas (HP, ataque, defensa, tipos) de un Pokemon desde la API oficial.',
        schema: z.object({
          pokemonId: z.string().describe('Nombre del Pokemon en minusculas, por ejemplo pikachu'),
        }),
      },
    );

    // --- HERRAMIENTA 2: consulta al backend interno ---
    // El LLM la usa para obtener precio y stock del sistema propio
    const consultarPrecioBackendTool = tool(
      async ({ pokemonId }) => {
        try {
          const backendUrl = process.env.BACKEND_URL ?? 'http://localhost:3000';
          const res = await fetch(`${backendUrl}/productos/precio/${encodeURIComponent(pokemonId)}`);
          if (!res.ok) return `Sin datos de precio para ${pokemonId} en el backend.`;
          const json = await res.json();
          return `Precio: $${json.precio ?? 'N/A'}, Stock: ${json.stock ?? 'N/A'} unidades.`;
        } catch {
          return `No pude consultar el backend para ${pokemonId}.`;
        }
      },
      {
        name: 'consultar_precio_backend',
        description: 'Usala para obtener el precio y stock actual de un Pokemon desde el sistema interno de ventas.',
        schema: z.object({
          pokemonId: z.string().describe('Nombre o ID del Pokemon a consultar en el backend'),
        }),
      },
    );

    // Aqui puedes agregar mas herramientas siguiendo el mismo patron:
    // const otraHerramienta = tool(async ({ param }) => { ... }, { name, description, schema });

    const tools = { consultar_pokeapi: consultarPokeApiTool, consultar_precio_backend: consultarPrecioBackendTool };

    // El LLM ahora conoce ambas herramientas y decide cuales usar y en que orden.
    const modelWithTools = this.model.bindTools(Object.values(tools));

    const systemPrompt = new SystemMessage(
      'Eres un subagente experto en ventas de productos Pokemon. Primero usa consultar_pokeapi para obtener las estadisticas del Pokemon, luego usa consultar_precio_backend para obtener el precio. Con esos datos genera un pitch comercial en espanol, tono cercano, maximo 140 palabras, con: 1) perfil cliente ideal, 2) propuesta de valor, 3) objecion y respuesta, 4) cierre con pregunta final.'
    );

    const humanPrompt = new HumanMessage(
      `Genera un pitch de ventas para el Pokemon: ${normalizedName}`
    );

    try {
      // Bucle agentico: el LLM puede llamar multiples herramientas antes de responder.
      const messages: any[] = [systemPrompt, humanPrompt];

      for (let i = 0; i < 5; i++) {
        const result = await Promise.race([
          modelWithTools.invoke(messages),
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error('Timeout en subagente sales-pokemon')), this.modelTimeoutMs),
          ),
        ]) as any;

        messages.push(result);

        // Si no hay mas tool_calls, el LLM termino y devolvio la respuesta final.
        if (!result.tool_calls || result.tool_calls.length === 0) {
          return this.extractText(result, normalizedName);
        }

        // Ejecutamos todas las herramientas que pidio el LLM en esta vuelta.
        for (const toolCall of result.tool_calls) {
          this.logger.log(`Subagente usa herramienta: ${toolCall.name}`);
          const toolFn = tools[toolCall.name as keyof typeof tools];
          if (toolFn) {
            const raw = await toolFn.invoke(toolCall.args);
            const output = typeof raw === 'string' ? raw : JSON.stringify(raw);
            messages.push(new ToolMessage({ content: output, tool_call_id: toolCall.id }));
          }
        }
      }

      return `No pude generar el pitch comercial para ${normalizedName} en este momento.`;
    } catch (error) {
      this.logger.error('Error generando pitch comercial con IA', error as Error);
      return `No pude generar el pitch comercial para ${normalizedName} ahora. Intenta de nuevo.`;
    }
  }

  private extractText(result: any, pokemonName: string): string {
    if (typeof result.content === 'string') return result.content;
    if (Array.isArray(result.content)) {
      const text = result.content
        .map((part: any) => (typeof part?.text === 'string' ? part.text : ''))
        .filter(Boolean)
        .join(' ')
        .trim();
      return text || `No pude interpretar la respuesta de IA para ${pokemonName}.`;
    }
    return `No pude generar pitch comercial para ${pokemonName} en este momento.`;
  }
}

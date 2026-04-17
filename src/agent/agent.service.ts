import { Injectable, Logger } from '@nestjs/common';
import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { tool } from "@langchain/core/tools";
import { z } from "zod"; // Para validar los esquemas de las herramientas
import { SalesPokemonSubagentService } from './sales-pokemon.subagent.service';
import { WeatherSubagentService } from './weather.subagent.service';
import { ProductsSubagentService } from './products.subagent.service';

@Injectable()
export class AgentService {
  // Orquestador principal: decide si responde directo o delega a herramientas/subagentes.
  private readonly logger = new Logger(AgentService.name);
  private model: ChatGoogleGenerativeAI | null = null;
  // Tiempo maximo de espera al proveedor de IA para no congelar el flujo conversacional.
  private readonly modelTimeoutMs = 15000;

  // Callback inyectado por WhatsaapService para evitar dependencia circular.
  // Se setea en onModuleInit() del WhatsaapService una vez que el socket esta listo.
  private sendWhatsAppMessageFn: ((phoneNumber: string, text: string) => Promise<void>) | null = null;

  setSendWhatsAppMessageCallback(fn: (phoneNumber: string, text: string) => Promise<void>) {
    this.sendWhatsAppMessageFn = fn;
  }

  constructor(
    private readonly salesPokemonSubagentService: SalesPokemonSubagentService,
    private readonly weatherSubagentService: WeatherSubagentService,
    private readonly productsSubagentService: ProductsSubagentService,
  ) {
    // Permite configurar una key distinta para el orquestador o reutilizar la general.
    const apiKey =
      process.env.AGENT_ORCHESTRATOR_API_KEY ||
      process.env.AGENT_PRODUCTS_API_KEY ||
      process.env.GOOGLE_API_KEY;

    // if 1: sin API key no se puede construir el cliente de Gemini.
    // Se hace return para permitir que la app siga viva en modo fallback.
    if (!apiKey) {
      this.logger.warn('No hay API key configurada (AGENT_ORCHESTRATOR_API_KEY, AGENT_PRODUCTS_API_KEY o GOOGLE_API_KEY).');
      return;
    }

    // Modelo base del orquestador: bajo temperature para respuestas consistentes en demos.
    this.model = new ChatGoogleGenerativeAI({
      apiKey,
      model: 'gemini-2.5-flash',
      temperature: 0,
    });
  }

  /**
   * 🤖 FUNCIÓN PRINCIPAL DEL ORQUESTADOR
   * Recibe el mensaje del usuario y coordina todo el flujo:
   * 1) deja que el LLM decida si necesita herramienta,
   * 2) ejecuta la herramienta elegida,
   * 3) devuelve respuesta final en texto.
   */
  async run(userQuery: string) {
    this.logger.log(`Procesando consulta: "${userQuery}"`);

    // if 2: si el modelo no existe (por falta de key), devolvemos mensaje amigable.
    // Esto evita un crash por intentar invocar this.model cuando es null.
    if (!this.model) {
      return 'No tengo configurada la API key de Google por ahora.';
    }

    // Herramienta simple local para operaciones matematicas.
    const calculatorTool = tool(
      async ({ a, b }) => {
        return (a + b).toString();
      },
      {
        name: 'sumar_numeros',
        description: 'Usala cuando el usuario quiera sumar dos numeros.',
        schema: z.object({
          a: z.number().describe('Primer numero'),
          b: z.number().describe('Segundo numero'),
        }),
      },
    );

    // Herramienta de negocio: delega al subagente experto en ventas de Pokemon.
    const pokemonSalesTool = tool(
      async ({ pokemonName }) => {
        return this.salesPokemonSubagentService.getPokemonSalesContext(pokemonName);
      },
      {
        name: 'consultar_pokemon_ventas',
        description: 'Usala cuando el usuario pregunte por un Pokemon para obtener datos y recomendacion de venta.',
        schema: z.object({
          pokemonName: z.string().describe('Nombre del Pokemon, por ejemplo pikachu'),
        }),
      },
    );

    // Herramienta de clima: delega al subagente que usa Open Meteo (gratis, sin API key).
    const weatherTool = tool(
      async ({ lugar }) => {
        return this.weatherSubagentService.getWeatherContext(lugar);
      },
      {
        name: 'consultar_clima',
        description: 'Usala cuando el usuario pregunte por el clima, temperatura, lluvia o tiempo atmosferico de cualquier ciudad o pais.',
        schema: z.object({
          lugar: z.string().describe('Ciudad o pais del que se quiere saber el clima, por ejemplo "Bogota" o "Colombia"'),
        }),
      },
    );

    // Herramienta de productos: delega al subagente que consulta el backend propio en el puerto 3001.
    const productsTool = tool(
      async ({ consulta }) => {
        return this.productsSubagentService.getProductsContext(consulta);
      },
      {
        name: 'buscar_productos_tienda',
        description: 'Usala cuando el usuario pregunte por productos de la tienda, quiera buscar articulos, ver precios, o pedir recomendaciones de compra.',
        schema: z.object({
          consulta: z.string().describe('Descripcion o nombre del producto que el usuario desea buscar, por ejemplo "camiseta negra" o "zapatos deportivos"'),
        }),
      },
    );

    // Herramienta de WhatsApp: permite al agente enviar un mensaje a cualquier numero.
    const sendWhatsAppMessageTool = tool(
      async ({ phoneNumber, message }) => {
        if (!this.sendWhatsAppMessageFn) {
          return 'El servicio de WhatsApp no esta disponible en este momento.';
        }
        await this.sendWhatsAppMessageFn(phoneNumber, message);
        return `Mensaje enviado correctamente al numero ${phoneNumber}.`;
      },
      {
        name: 'enviar_mensaje_whatsapp',
        description: 'Usala cuando el usuario quiera enviar un mensaje de WhatsApp a un numero de telefono especifico.',
        schema: z.object({
          phoneNumber: z.string().describe('Numero de telefono del destinatario, por ejemplo "573001234567"'),
          message: z.string().describe('Texto del mensaje a enviar'),
        }),
      },
    );

    // El LLM ahora puede "llamar" estas herramientas cuando lo considere necesario.
    const modelWithTools = this.model.bindTools([calculatorTool, pokemonSalesTool, weatherTool, productsTool, sendWhatsAppMessageTool]);

    // Reglas del orquestador: tono, rol y cuando usar cada herramienta.
    const systemPrompt = new SystemMessage(
      'Eres un asistente multiproposito de una tienda en linea. Si necesitas sumar usa la herramienta de suma. Si preguntan por un Pokemon, usa consultar_pokemon_ventas. Si preguntan por el clima o temperatura de algun lugar, usa consultar_clima. Si preguntan por productos, articulos, precios o quieren comprar algo, usa buscar_productos_tienda. Si el usuario quiere enviar un mensaje de WhatsApp a alguien, usa enviar_mensaje_whatsapp. Responde siempre en espanol de forma amable y util.'
    );

    let result: any;

    try {
      // Ejecutamos con timeout para evitar bloqueos si el proveedor tarda demasiado.
      result = await Promise.race([
        modelWithTools.invoke([
          systemPrompt,
          new HumanMessage(userQuery),
        ]),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('Timeout consultando Gemini')), this.modelTimeoutMs),
        ),
      ]);
    } catch (error) {
      // if 3 (error de proveedor/timeout): respondemos fallback y no rompemos el bot.
      this.logger.error('Error consultando el modelo de Gemini', error as Error);
      return 'Tuve un problema consultando la IA en este momento. Intenta de nuevo en un instante.';
    }

    // if 4: cuando hay tool_calls, el modelo NO respondio texto final, pidio ejecutar una funcion.
    // Aqui actuamos como "runtime" de herramientas.
    if (result.tool_calls && result.tool_calls.length > 0) {
      const firstToolCall = result.tool_calls[0];
      this.logger.log(`La IA decidio usar la herramienta: ${firstToolCall.name}`);

      // if 5: rama de calculadora.
      // Sirve para demo de tool calling simple con argumentos tipados.
      if (firstToolCall.name === 'sumar_numeros') {
        try {
          const args = firstToolCall.args as { a: number; b: number };
          const toolResult = await calculatorTool.invoke(args);
          return `El resultado es ${toolResult}.`;
        } catch (error) {
          // Si falla la herramienta local, devolvemos error controlado.
          this.logger.error('Error ejecutando la herramienta sumar_numeros', error as Error);
          return 'No pude completar el calculo en este momento.';
        }
      }

      // if 6: rama de subagente experto de ventas Pokemon.
      // El orquestador delega en un servicio especializado para mantener separacion de responsabilidades.
      if (firstToolCall.name === 'consultar_pokemon_ventas') {
        try {
          const args = firstToolCall.args as { pokemonName: string };
          const toolResult = await pokemonSalesTool.invoke(args);
          return toolResult;
        } catch (error) {
          // Si falla la API externa o la IA del subagente, no caemos: respondemos fallback.
          this.logger.error('Error ejecutando la herramienta consultar_pokemon_ventas', error as Error);
          return 'No pude consultar la informacion del Pokemon en este momento.';
        }
      }

      // if 7: rama de clima.
      if (firstToolCall.name === 'consultar_clima') {
        try {
          const args = firstToolCall.args as { lugar: string };
          const toolResult = await weatherTool.invoke(args);
          return toolResult as string;
        } catch (error) {
          this.logger.error('Error ejecutando la herramienta consultar_clima', error as Error);
          return 'No pude consultar el clima en este momento.';
        }
      }

      // if 8: rama de productos de la tienda.
      // Se llama directamente al subagente para preservar el objeto { text, images }.
      if (firstToolCall.name === 'buscar_productos_tienda') {
        try {
          const args = firstToolCall.args as { consulta: string };
          return await this.productsSubagentService.getProductsContext(args.consulta);
        } catch (error) {
          this.logger.error('Error ejecutando la herramienta buscar_productos_tienda', error as Error);
          return 'No pude buscar los productos en este momento.';
        }
      }

      // if 9: rama de envio de mensaje por WhatsApp.
      if (firstToolCall.name === 'enviar_mensaje_whatsapp') {
        try {
          const args = firstToolCall.args as { phoneNumber: string; message: string };
          const toolResult = await sendWhatsAppMessageTool.invoke(args);
          return toolResult;
        } catch (error) {
          this.logger.error('Error ejecutando la herramienta enviar_mensaje_whatsapp', error as Error);
          return 'No pude enviar el mensaje de WhatsApp en este momento.';
        }
      }

      // if 10 (nombre de herramienta desconocido): protege contra tool calls inesperados.
      return 'Puedo ayudarte con eso, pero esa herramienta aun no esta implementada.';
    }

    // if 8: si result.content es string, ya tenemos respuesta final lista para enviar.
    if (typeof result.content === 'string') {
      return result.content;
    }

    // if 9: algunos proveedores devuelven bloques [{text: ...}] en vez de string plano.
    // Esta rama los compacta en una sola cadena para WhatsApp.
    if (Array.isArray(result.content)) {
      const textParts = result.content
        .map((part: any) => (typeof part?.text === 'string' ? part.text : ''))
        .filter(Boolean);

      return textParts.join(' ').trim() || 'No tengo una respuesta en este momento.';
    }

    // Fallback final: cualquier formato no contemplado termina aqui.
    return 'No tengo una respuesta en este momento.';
  }
}

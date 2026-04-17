import { Injectable, Logger } from '@nestjs/common';
import { ChatGoogleGenerativeAI } from '@langchain/google-genai';
import { HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages';
import { tool } from '@langchain/core/tools';
import { z } from 'zod';

@Injectable()
export class WeatherSubagentService {
  // Subagente especializado: consulta clima en tiempo real usando Open Meteo (gratis, sin API key).
  private readonly logger = new Logger(WeatherSubagentService.name);
  private readonly modelTimeoutMs = 12000;
  private model: ChatGoogleGenerativeAI | null = null;

  constructor() {
    const apiKey =
      process.env.AGENT_PRODUCTS_API_KEY ||
      process.env.AGENT_ORCHESTRATOR_API_KEY ||
      process.env.GOOGLE_API_KEY;

    if (!apiKey) {
      this.logger.warn('No hay API key para weather subagent. Se usara fallback de texto.');
      return;
    }

    // Temperature 0 para respuestas de datos concretos como el clima.
    this.model = new ChatGoogleGenerativeAI({
      apiKey,
      model: 'gemini-2.5-flash',
      temperature: 0,
    });
  }

  async getWeatherContext(lugar: string): Promise<string> {
    const normalizedLugar = lugar.trim();

    if (!normalizedLugar) {
      return 'No recibi el nombre del lugar.';
    }

    if (!this.model) {
      return 'No tengo API key configurada para generar analisis del clima.';
    }

    // --- HERRAMIENTA 1: geocoding ---
    // Convierte nombre de ciudad o pais en coordenadas (lat, lon).
    // API: https://open-meteo.com/en/docs/geocoding-api (gratis, sin key)
    const buscarCoordenadasTool = tool(
      async ({ ciudad }) => {
        try {
          const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(ciudad)}&count=1&language=es&format=json`;
          const res = await fetch(url);
          if (!res.ok) return `No pude encontrar coordenadas para "${ciudad}".`;
          const json = await res.json();
          const resultado = json.results?.[0];
          if (!resultado) return `No encontre la ubicacion "${ciudad}" en el geocoder.`;
          return JSON.stringify({
            nombre: resultado.name,
            pais: resultado.country,
            latitud: resultado.latitude,
            longitud: resultado.longitude,
            zona_horaria: resultado.timezone,
          });
        } catch {
          return `Error al buscar coordenadas para "${ciudad}".`;
        }
      },
      {
        name: 'buscar_coordenadas',
        description: 'Usala para convertir el nombre de una ciudad o pais en coordenadas geograficas (latitud y longitud) necesarias para consultar el clima.',
        schema: z.object({
          ciudad: z.string().describe('Nombre de la ciudad o pais a buscar, por ejemplo "Bogota" o "Colombia"'),
        }),
      },
    );

    // --- HERRAMIENTA 2: consulta de clima actual ---
    // Recibe lat/lon y devuelve temperatura, humedad, viento y descripcion del estado.
    // API: https://open-meteo.com/en/docs (gratis, sin key)
    const consultarClimaTool = tool(
      async ({ latitud, longitud, zona_horaria }) => {
        try {
          const tz = encodeURIComponent(zona_horaria ?? 'auto');
          const url = `https://api.open-meteo.com/v1/forecast?latitude=${latitud}&longitude=${longitud}&current=temperature_2m,relative_humidity_2m,wind_speed_10m,weather_code,apparent_temperature&timezone=${tz}&forecast_days=1`;
          const res = await fetch(url);
          if (!res.ok) return 'No pude obtener datos del clima para esas coordenadas.';
          const json = await res.json();
          const c = json.current;
          // Mapeamos el weather_code de WMO a una descripcion legible.
          const descripcion = mapearCodigoClima(Number(c?.weather_code ?? 0));
          return JSON.stringify({
            temperatura: `${c?.temperature_2m ?? 'N/A'}°C`,
            sensacion_termica: `${c?.apparent_temperature ?? 'N/A'}°C`,
            humedad: `${c?.relative_humidity_2m ?? 'N/A'}%`,
            viento: `${c?.wind_speed_10m ?? 'N/A'} km/h`,
            estado: descripcion,
          });
        } catch {
          return 'Error al consultar el clima con esas coordenadas.';
        }
      },
      {
        name: 'consultar_clima',
        description: 'Usala para obtener el clima actual (temperatura, humedad, viento, estado del cielo) dadas las coordenadas geograficas de un lugar.',
        schema: z.object({
          latitud: z.number().describe('Latitud geografica del lugar'),
          longitud: z.number().describe('Longitud geografica del lugar'),
          zona_horaria: z.string().optional().describe('Zona horaria del lugar, por ejemplo America/Bogota'),
        }),
      },
    );

    const tools = {
      buscar_coordenadas: buscarCoordenadasTool,
      consultar_clima: consultarClimaTool,
    };

    // El LLM conoce ambas herramientas y decide el orden: primero coordenadas, luego clima.
    const modelWithTools = this.model.bindTools(Object.values(tools));

    const systemPrompt = new SystemMessage(
      'Eres un subagente experto en clima. Primero usa buscar_coordenadas para obtener lat/lon del lugar solicitado, luego usa consultar_clima con esas coordenadas. Con los datos obtenidos da un resumen claro del clima actual en espanol: temperatura, sensacion termica, humedad, viento y estado del cielo. Sé conciso y util, maximo 100 palabras.'
    );

    const humanPrompt = new HumanMessage(
      `Dame el clima actual de: ${normalizedLugar}`
    );

    try {
      const messages: any[] = [systemPrompt, humanPrompt];

      // Bucle agentico: el LLM llama buscar_coordenadas, luego consultar_clima, luego responde.
      for (let i = 0; i < 5; i++) {
        const result = await Promise.race([
          modelWithTools.invoke(messages),
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error('Timeout en subagente weather')), this.modelTimeoutMs),
          ),
        ]) as any;

        messages.push(result);

        // Sin tool_calls = respuesta final lista.
        if (!result.tool_calls || result.tool_calls.length === 0) {
          return this.extractText(result, normalizedLugar);
        }

        // Ejecutamos las herramientas que pidio el LLM.
        for (const toolCall of result.tool_calls) {
          this.logger.log(`Weather subagente usa herramienta: ${toolCall.name}`);
          const toolFn = tools[toolCall.name as keyof typeof tools] as any;
          if (toolFn) {
            const raw = await toolFn.invoke(toolCall.args);
            const output = typeof raw === 'string' ? raw : JSON.stringify(raw);
            messages.push(new ToolMessage({ content: output, tool_call_id: toolCall.id }));
          }
        }
      }

      return `No pude obtener el clima de ${normalizedLugar} en este momento.`;
    } catch (error) {
      this.logger.error('Error consultando clima con IA', error as Error);
      return `No pude consultar el clima de ${normalizedLugar} ahora. Intenta de nuevo.`;
    }
  }

  private extractText(result: any, lugar: string): string {
    if (typeof result.content === 'string') return result.content;
    if (Array.isArray(result.content)) {
      const text = result.content
        .map((part: any) => (typeof part?.text === 'string' ? part.text : ''))
        .filter(Boolean)
        .join(' ')
        .trim();
      return text || `No pude interpretar la respuesta del clima para ${lugar}.`;
    }
    return `No pude generar el reporte de clima para ${lugar} en este momento.`;
  }
}

// Mapeo de codigos WMO (World Meteorological Organization) a descripciones en espanol.
// Referencia: https://open-meteo.com/en/docs#weathervariables
function mapearCodigoClima(code: number): string {
  if (code === 0) return 'Cielo despejado';
  if (code <= 2) return 'Parcialmente nublado';
  if (code === 3) return 'Nublado';
  if (code <= 49) return 'Niebla';
  if (code <= 59) return 'Llovizna';
  if (code <= 69) return 'Lluvia';
  if (code <= 79) return 'Nieve';
  if (code <= 84) return 'Chubascos';
  if (code <= 99) return 'Tormenta electrica';
  return 'Estado desconocido';
}

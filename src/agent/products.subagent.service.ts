// Injectable y Logger son utilidades de NestJS:
// - Injectable marca esta clase como un "provider" que NestJS puede inyectar en otros servicios.
// - Logger es el sistema de logs propio de NestJS (muestra mensajes en consola con formato).
import { Injectable, Logger } from '@nestjs/common';

// ChatGoogleGenerativeAI es el wrapper de LangChain para hablar con los modelos de Google (Gemini).
import { ChatGoogleGenerativeAI } from '@langchain/google-genai';

// Tipos de mensajes que entiende LangChain para armar la conversación con el LLM:
// - HumanMessage: mensaje que viene del usuario.
// - SystemMessage: instrucciones iniciales que le damos al LLM (define su rol y comportamiento).
// - ToolMessage: resultado de ejecutar una herramienta, que se le devuelve al LLM para que continúe.
import { HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages';

// tool() es una función de LangChain para definir herramientas que el LLM puede "pedir" ejecutar.
import { tool } from '@langchain/core/tools';

// zod es una librería de validación de esquemas. Se usa para describir los parámetros
// que cada herramienta espera recibir. El LLM los usa para saber qué argumentos pasar.
import { z } from 'zod';

// path es un módulo nativo de Node.js para construir rutas de archivos de forma segura
// en cualquier sistema operativo (usa \ en Windows y / en Linux/Mac automáticamente).
import * as path from 'path';

// URL base del backend propio donde están los productos.
// Todas las llamadas HTTP de este subagente apuntan a este servidor.
const PRODUCTS_API_BASE = 'http://localhost:3001';

// Ruta absoluta al PDF del catálogo.
// process.cwd() devuelve la carpeta raíz del proyecto desde donde se lanzó Node.
// path.join() une las partes de la ruta de forma segura sin importar el OS.
const CATALOG_PDF_PATH = path.join(
  process.cwd(),
  'src',
  'agent',
  'Curso Whastapp con IA - Instalacion Inicial.pdf',
);

// Interfaz que define la forma del resultado que devuelve este subagente.
// - text: el texto de respuesta generado por el LLM.
// - images: lista de imágenes encontradas durante la búsqueda (url + caption).
// - document: (opcional) PDF a enviar por WhatsApp cuando pidan el catálogo.
export interface ProductsAgentResult {
  text: string;
  images: { url: string; caption: string }[];
  document?: { filePath: string; fileName: string; mimetype: string };
}

// @Injectable() le dice a NestJS que esta clase es un servicio inyectable.
@Injectable()
export class ProductsSubagentService {
  // Logger con el nombre de esta clase, útil para identificar los logs en consola.
  private readonly logger = new Logger(ProductsSubagentService.name);

  // Tiempo máximo (en ms) que esperamos respuesta del LLM antes de cancelar.
  // 12000ms = 12 segundos.
  private readonly modelTimeoutMs = 12000;

  // Instancia del modelo de IA. Puede ser null si no hay API key configurada.
  private model: ChatGoogleGenerativeAI | null = null;

  constructor() {
    // Buscamos la API key en las variables de entorno, en orden de prioridad:
    // 1. AGENT_PRODUCTS_API_KEY  → key específica para este subagente
    // 2. AGENT_ORCHESTRATOR_API_KEY → key del orquestador (compartida)
    // 3. GOOGLE_API_KEY → fallback genérico
    const apiKey =
      process.env.AGENT_PRODUCTS_API_KEY ||
      process.env.AGENT_ORCHESTRATOR_API_KEY ||
      process.env.GOOGLE_API_KEY;

    // Si no hay ninguna key, avisamos con un warning y dejamos this.model en null.
    // El servicio igual funciona pero usará respuestas de fallback sin IA.
    if (!apiKey) {
      this.logger.warn('No hay API key para products subagent. Se usara fallback de texto.');
      return;
    }

    // Creamos la instancia del modelo Gemini 2.5 Flash.
    // temperature: 0 → respuestas deterministas y consistentes (no creativas),
    // ideal para buscar productos donde queremos precisión.
    this.model = new ChatGoogleGenerativeAI({
      apiKey,
      model: 'gemini-2.5-flash',
      temperature: 0,
    });
  }

  // Método principal del subagente. Recibe una consulta en lenguaje natural
  // y devuelve texto de respuesta + imágenes encontradas.
  async getProductsContext(consulta: string): Promise<ProductsAgentResult> {
    // Limpiamos espacios al inicio y al final de la consulta.
    const normalizedConsulta = consulta.trim();

    // Si la consulta está vacía después de limpiarla, respondemos de inmediato.
    if (!normalizedConsulta) {
      return { text: 'No recibi ninguna consulta de productos.', images: [] };
    }

    // Si no tenemos modelo (no hay API key), respondemos con mensaje de error.
    if (!this.model) {
      return { text: 'No tengo API key configurada para buscar productos.', images: [] };
    }

    // Array donde acumulamos las imágenes que encontremos durante la búsqueda.
    // Se llena dentro de la herramienta buscar_productos y se devuelve al final.
    const foundImages: { url: string; caption: string }[] = [];

    // Variable donde guardamos el PDF del catálogo si el LLM decide enviarlo.
    // Empieza en undefined y solo se asigna si la herramienta enviar_catalogo es invocada.
    let foundDocument: ProductsAgentResult['document'] = undefined;

    // ─────────────────────────────────────────────────────────────────
    // HERRAMIENTA 1: buscar_productos
    // El LLM la invoca cuando necesita buscar productos por palabra clave.
    // Hace un GET a /products/search?q=... en el backend propio.
    // ─────────────────────────────────────────────────────────────────
    const buscarProductosTool = tool(
      async ({ q }) => {
        try {
          // Construimos la URL codificando correctamente el parámetro de búsqueda.
          // encodeURIComponent evita errores con espacios o caracteres especiales.
          const url = `${PRODUCTS_API_BASE}/products/search?q=${encodeURIComponent(q ?? '')}`;
          const res = await fetch(url);

          // Si el servidor responde con un código de error (4xx, 5xx), informamos al LLM.
          if (!res.ok) {
            return `El servidor de productos respondio con error ${res.status}.`;
          }

          // Parseamos el cuerpo de la respuesta como array de productos.
          const productos: any[] = await res.json();

          // Si no hay resultados, le decimos al LLM que no se encontró nada.
          if (!Array.isArray(productos) || productos.length === 0) {
            return `No encontre productos que coincidan con "${q}".`;
          }

          // Limitamos a los primeros 10 productos para no saturar el contexto del LLM
          // (los contextos tienen límite de tokens).
          const recortados = productos.slice(0, 10);

          // De los primeros 3 resultados, capturamos la imagen si existe.
          // Estas imágenes se enviarán después por WhatsApp junto al texto.
          for (const p of recortados.slice(0, 3)) {
            if (p.imageUrl) {
              foundImages.push({
                url: p.imageUrl,
                caption: `${p.name} - $${p.price}`, // Texto descriptivo de la imagen.
              });
            }
          }

          // Devolvemos los productos como string JSON para que el LLM los lea.
          return JSON.stringify(recortados);
        } catch (err: any) {
          // Si hay un error de red o de parsing, lo logueamos y devolvemos mensaje al LLM.
          this.logger.error('Error al conectar con la API de productos', err);
          return 'No pude conectarme al servidor de productos. Verifica que este corriendo en el puerto 3001.';
        }
      },
      {
        // Nombre único que el LLM usa para invocar esta herramienta.
        name: 'buscar_productos',
        // Descripción que lee el LLM para decidir cuándo y cómo usar esta herramienta.
        description:
          'Busca productos en la tienda usando una palabra clave. Devuelve id, name, description, price e imageUrl de cada producto encontrado.',
        // Esquema de los parámetros que debe pasar el LLM al invocar la herramienta.
        schema: z.object({
          q: z.string().describe('Palabra clave o nombre del producto a buscar, por ejemplo "camiseta" o "zapatos"'),
        }),
      },
    );

    // ─────────────────────────────────────────────────────────────────
    // HERRAMIENTA 2: obtener_producto
    // El LLM la usa cuando ya tiene el ID de un producto y quiere su detalle completo.
    // Hace un GET a /products/:id en el backend propio.
    // ─────────────────────────────────────────────────────────────────
    const obtenerProductoTool = tool(
      async ({ id }) => {
        try {
          // Construimos la URL con el ID del producto directamente en la ruta.
          const url = `${PRODUCTS_API_BASE}/products/${id}`;
          const res = await fetch(url);

          // Si no existe el producto o hay error, informamos al LLM.
          if (!res.ok) {
            return `No encontre el producto con id ${id} (status ${res.status}).`;
          }

          // Parseamos el producto y lo devolvemos como JSON string para el LLM.
          const producto = await res.json();
          return JSON.stringify(producto);
        } catch (err: any) {
          this.logger.error('Error al obtener detalle del producto', err);
          return `No pude obtener el detalle del producto con id ${id}.`;
        }
      },
      {
        name: 'obtener_producto',
        description:
          'Obtiene el detalle completo de un producto especifico dado su ID numerico.',
        schema: z.object({
          id: z.number().describe('ID numerico del producto'),
        }),
      },
    );

    // ─────────────────────────────────────────────────────────────────
    // HERRAMIENTA 3: enviar_catalogo
    // El LLM la invoca cuando el usuario pide el catálogo de productos.
    // No llama a ninguna API externa: simplemente registra el PDF para enviarlo
    // por WhatsApp al finalizar el turno agéntico.
    // ─────────────────────────────────────────────────────────────────
    const enviarCatalogoTool = tool(
      async () => {
        // Guardamos la referencia al PDF en foundDocument.
        // El WhatsaapService leerá este campo y enviará el archivo al usuario.
        foundDocument = {
          filePath: CATALOG_PDF_PATH,
          fileName: 'Catalogo.pdf',
          mimetype: 'application/pdf',
        };
        // Devolvemos confirmación al LLM para que genere el mensaje de texto que acompaña al PDF.
        return 'El catálogo PDF está listo para ser enviado al usuario.';
      },
      {
        name: 'enviar_catalogo',
        description:
          'Úsala cuando el usuario pida el catálogo, el PDF, el listado completo de productos o quiera ver todo lo disponible. Prepara el PDF del catálogo para enviarlo por WhatsApp.',
        // Sin parámetros: el LLM la invoca sin argumentos.
        schema: z.object({}),
      },
    );

    // Mapa de herramientas disponibles. La clave es el nombre que usa el LLM para invocarlas.
    // Esto permite buscar la función correcta por nombre en el bucle agéntico.
    const tools = {
      buscar_productos: buscarProductosTool,
      obtener_producto: obtenerProductoTool,
      enviar_catalogo: enviarCatalogoTool,
    };

    // Le "atamos" las herramientas al modelo. Ahora el LLM sabe que puede pedirlas
    // y LangChain las incluirá en cada llamada a la API de Gemini.
    const modelWithTools = this.model.bindTools(Object.values(tools));

    // Instrucciones del sistema: definen el rol del LLM y cómo debe comportarse.
    // Este mensaje no lo ve el usuario, solo el LLM.
    const systemPrompt = new SystemMessage(
      'Eres un subagente experto en productos de una tienda en linea. ' +
      'Cuando el usuario pregunte por productos, usa buscar_productos para obtener la lista. ' +
      'Si el usuario quiere el detalle de un producto especifico y tienes su ID, usa obtener_producto. ' +
      'Si el usuario pide el catalogo, el PDF, el listado completo o quiere ver todo lo disponible, usa enviar_catalogo. ' +
      'Presenta los resultados de forma amigable: nombre, precio y una breve descripcion de cada producto. ' +
      'Si hay imagen disponible, menciona que esta disponible. Responde siempre en espanol y de forma concisa.',
    );

    // Mensaje del usuario que disparó este subagente.
    const humanPrompt = new HumanMessage(
      `El usuario pregunta: ${normalizedConsulta}`,
    );

    try {
      // Historial de mensajes de la conversación. Empieza con system + human.
      // En cada vuelta del bucle se van agregando los resultados del LLM y de las herramientas.
      const messages: any[] = [systemPrompt, humanPrompt];

      // ─────────────────────────────────────────────────────────────────
      // BUCLE AGÉNTICO (máximo 5 iteraciones)
      // En cada vuelta el LLM puede:
      //   a) Pedir que ejecutemos una herramienta (tool_calls) → seguimos el bucle.
      //   b) Dar la respuesta final en texto (sin tool_calls) → salimos.
      // ─────────────────────────────────────────────────────────────────
      for (let i = 0; i < 5; i++) {
        // Llamamos al LLM con todo el historial de mensajes.
        // Promise.race compite entre la llamada real y un timer:
        // si el LLM no responde en modelTimeoutMs, lanzamos un error de timeout.
        const result = await Promise.race([
          modelWithTools.invoke(messages),
          new Promise((_, reject) =>
            setTimeout(
              () => reject(new Error('Timeout en subagente products')),
              this.modelTimeoutMs,
            ),
          ),
        ]) as any;

        // Agregamos la respuesta del LLM al historial para que la próxima vuelta
        // tenga contexto de todo lo que ya pasó.
        messages.push(result);

        // Si el LLM no pidió ninguna herramienta, es porque ya tiene la respuesta final.
        // Extraemos el texto y retornamos junto con las imágenes y el documento encontrados.
        if (!result.tool_calls || result.tool_calls.length === 0) {
          return { text: this.extractText(result, normalizedConsulta), images: foundImages, document: foundDocument };
        }

        // Si el LLM pidió herramientas, las ejecutamos una por una.
        for (const toolCall of result.tool_calls) {
          // Logueamos qué herramienta está usando para poder debuggear.
          this.logger.log(`Products subagente usa herramienta: ${toolCall.name}`);

          // Buscamos la función de la herramienta por su nombre en el mapa tools{}.
          const toolFn = tools[toolCall.name as keyof typeof tools] as any;

          if (toolFn) {
            // Ejecutamos la herramienta con los argumentos que decidió el LLM.
            const raw = await toolFn.invoke(toolCall.args);

            // Nos aseguramos de que el resultado sea un string (el LLM solo puede leer strings).
            const output = typeof raw === 'string' ? raw : JSON.stringify(raw);

            // Agregamos el resultado al historial como ToolMessage,
            // vinculado al tool_call_id para que el LLM sepa a qué llamada corresponde.
            messages.push(
              new ToolMessage({ content: output, tool_call_id: toolCall.id }),
            );
          }
        }
      }

      // Si llegamos aquí, el LLM usó las 5 iteraciones sin dar respuesta final.
      // Igual devolvemos foundDocument por si se invocó la herramienta en alguna vuelta.
      return { text: `No pude encontrar productos para "${normalizedConsulta}" en este momento.`, images: foundImages, document: foundDocument };
    } catch (error) {
      // Cualquier error inesperado (red, timeout, parsing) llega aquí.
      this.logger.error('Error consultando productos con IA', error as Error);
      return { text: 'No pude buscar productos ahora. Intenta de nuevo.', images: [] };
    }
  }

  // Extrae el texto legible de la respuesta del LLM.
  // LangChain puede devolver el contenido como string simple o como array de partes
  // (por ejemplo cuando el modelo mezcla texto con imágenes u otros tipos).
  private extractText(result: any, consulta: string): string {
    // Caso 1: el contenido ya es un string directo → lo devolvemos tal cual.
    if (typeof result.content === 'string') return result.content;

    // Caso 2: el contenido es un array de partes (multimodal).
    // Buscamos todas las partes que tengan texto, las concatenamos y limpiamos.
    if (Array.isArray(result.content)) {
      const text = result.content
        .map((part: any) => (typeof part?.text === 'string' ? part.text : ''))
        .filter(Boolean)      // eliminamos partes vacías
        .join(' ')            // unimos con espacio
        .trim();              // limpiamos espacios sobrantes
      return text || `No pude interpretar la respuesta para la busqueda de "${consulta}".`;
    }

    // Caso 3: formato desconocido → mensaje de fallback.
    return `No pude generar la respuesta para "${consulta}" en este momento.`;
  }
}

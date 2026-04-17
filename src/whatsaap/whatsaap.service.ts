// Importaciones de NestJS:
// - BadRequestException: lanza un error HTTP 400 cuando el input del usuario es inválido.
// - Injectable: marca la clase como un provider que NestJS puede inyectar en otros servicios.
// - Logger: sistema de logs de NestJS con formato y niveles (log, warn, error).
// - OnModuleInit: interfaz que obliga a implementar onModuleInit(), que se ejecuta automáticamente al arrancar el módulo.
// - ServiceUnavailableException: lanza un error HTTP 503 cuando un servicio externo no está disponible.
import { BadRequestException, Injectable, Logger, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';

// Importaciones de Baileys (@whiskeysockets/baileys), la librería que simula WhatsApp Web:
// - makeWASocket: función principal que crea la conexión al servidor de WhatsApp.
// - useMultiFileAuthState: guarda y carga las credenciales de sesión en archivos locales (carpeta /session).
//   Así no hay que escanear el QR cada vez que reinicia el servidor.
// - DisconnectReason: enum con los códigos de desconexión de WhatsApp (loggedOut, connectionClosed, etc.).
// - Browsers: utilidad para indicar qué tipo de navegador simulamos al conectarnos.
// - fetchLatestBaileysVersion: descarga la versión más reciente del protocolo de WhatsApp Web
//   para evitar que nos desconecten por usar una versión vieja.
import makeWASocket, { 
  useMultiFileAuthState, 
  DisconnectReason, 
  Browsers,
  fetchLatestBaileysVersion 
} from '@whiskeysockets/baileys';

// qrcode: librería para convertir el string del QR en una imagen ASCII imprimible en la terminal.
// Se usa para que el desarrollador pueda escanear el QR sin interfaz gráfica.
import * as qrcode from 'qrcode';

// Boom: librería de manejo de errores HTTP de hapi. Baileys la usa internamente para describir
// el motivo de desconexión. La importamos para leer el statusCode del error de cierre.
import { Boom } from '@hapi/boom';

// fs es el módulo nativo de Node.js para leer y escribir archivos del sistema.
// Lo usamos para leer el PDF del catálogo en memoria antes de enviarlo por WhatsApp.
import * as fs from 'fs';

// AgentService: el orquestador de IA. WhatsaapService lo usa para procesar el texto
// recibido y obtener una respuesta inteligente.
import { AgentService } from '../agent/agent.service';

// @Injectable() le dice a NestJS que esta clase es un servicio inyectable en otros módulos.
@Injectable()
// implements OnModuleInit: obliga a tener el método onModuleInit() que NestJS llama
// automáticamente cuando el módulo termina de inicializarse.
export class WhatsaapService implements OnModuleInit {
  // Logger con el nombre de esta clase para identificar sus mensajes en la consola.
  private readonly logger = new Logger(WhatsaapService.name);

  // sock: el socket de conexión con WhatsApp. Se inicializa en connecttoWhatsApp().
  // Es 'any' porque Baileys no exporta el tipo del socket directamente.
  private sock: any;

  // NestJS inyecta automáticamente el AgentService aquí gracias al sistema de DI (Dependency Injection).
  // 'private readonly' significa que solo se puede leer dentro de esta clase y no se puede reasignar.
  constructor(private readonly agentService: AgentService) {}

  // onModuleInit() se ejecuta automáticamente una sola vez cuando NestJS termina
  // de construir todos los providers del módulo. Es el lugar ideal para iniciar conexiones externas.
  async onModuleInit() {
    // Registramos el callback de envio de mensajes en el AgentService para que el tool
    // enviar_mensaje_whatsapp pueda usar el socket sin crear dependencia circular.
    this.agentService.setSendWhatsAppMessageCallback(
      (phoneNumber: string, text: string) => this.sendMessage(phoneNumber, text),
    );
    await this.connecttoWhatsApp();
  }

  async connecttoWhatsApp() {
    // useMultiFileAuthState('session') lee (o crea si no existe) los archivos de credenciales
    // en la carpeta /session. Devuelve:
    // - state: el estado actual de autenticación (claves, tokens, etc.)
    // - saveCreds: función que hay que llamar cada vez que las credenciales cambian para persistirlas.
    const { state, saveCreds } = await useMultiFileAuthState('session');

    // Descarga la versión más reciente del protocolo de WhatsApp Web.
    // Si no se actualiza, WhatsApp puede rechazar la conexión por versión obsoleta.
    const { version } = await fetchLatestBaileysVersion();

    // makeWASocket() crea el socket que gestiona toda la comunicación con los servidores de WhatsApp.
    this.sock = makeWASocket({
      version,                              // versión del protocolo descargada arriba
      auth: state,                          // credenciales de sesión (si ya existe sesión, se conecta sin QR)
      browser: Browsers.appropriate('Chrome'), // le dice a WhatsApp que somos un navegador Chrome (más estable)
      syncFullHistory: false,               // no descarga el historial completo de chats al conectar (más rápido)
      shouldSyncHistoryMessage: () => false, // función que indica que no sincronice mensajes históricos
    });

    // Cada vez que Baileys actualiza las credenciales internamente (rotación de claves, etc.),
    // llamamos a saveCreds() para guardarlas en disco y no perder la sesión.
    this.sock.ev.on('creds.update', saveCreds);

    // ─────────────────────────────────────────────────────────────────
    // EVENTO: messages.upsert
    // Se dispara cada vez que llegan mensajes nuevos o actualizados.
    // 'upsert' viene de "insert or update": puede ser un mensaje nuevo o una edición.
    // ─────────────────────────────────────────────────────────────────
    this.sock.ev.on('messages.upsert', async ({ messages, type }) => {
      // 'type' puede ser 'notify' (mensaje nuevo en tiempo real) o 'append' (sincronización de historial).
      // Solo procesamos 'notify' para responder solo a mensajes nuevos, no al historial cargado.
      if (type !== 'notify') return;

      // Iteramos sobre cada mensaje recibido (normalmente es uno, pero puede ser varios en batch).
      for (const msg of messages) {
        try {
          // Si el mensaje no tiene contenido (ej. notificaciones del sistema), lo saltamos.
          if (!msg.message) continue;

          // msg.key.fromMe es true cuando el mensaje lo envió este mismo bot.
          // Lo ignoramos para no responder a nuestros propios mensajes y evitar bucles infinitos.
          if (msg.key.fromMe) continue;

          // Extraemos el texto del mensaje usando nuestra función helper (ver abajo).
          // Soporta texto normal, respuestas, captions de imágenes, etc.
          const text = this.extractMessageText(msg.message);

          // Si no hay texto extraíble (ej. stickers, mensajes de voz sin transcripción), saltamos.
          if (!text) continue;

          // Logueamos de quién llegó el mensaje y su contenido para debugging.
          this.logger.log(`Nuevo mensaje de ${msg.key.remoteJid}: ${text}`);

          // Mandamos el texto al orquestador de IA y esperamos la respuesta.
          // agentResponse puede ser:
          //   - string: para respuestas de texto (clima, Pokémon, calculadora)
          //   - { text, images }: para respuestas de productos con imágenes adjuntas
          const agentResponse = await this.agentService.run(text);

          // remoteJid es el identificador del chat de destino en WhatsApp.
          // Formato: "5493412345678@s.whatsapp.net" (usuario) o "123456789@g.us" (grupo).
          const remoteJid = msg.key.remoteJid;

          if (remoteJid) {
            // Verificamos si la respuesta es un objeto con texto e imágenes (subagente de productos).
            if (typeof agentResponse === 'object' && agentResponse !== null && 'text' in agentResponse) {
              const { text: responseText, images } = agentResponse as { text: string; images: { url: string; caption: string }[] };

              // Primero enviamos el texto de la respuesta.
              await this.sock.sendMessage(remoteJid, { text: responseText });

              // Luego enviamos cada imagen encontrada como mensaje separado con su caption.
              // ?? [] evita un error si images fuera undefined.
              for (const img of (images ?? [])) {
                await this.sock.sendMessage(remoteJid, {
                  image: { url: img.url },   // Baileys descarga la imagen desde la URL automáticamente
                  caption: img.caption,       // Texto que aparece debajo de la imagen en WhatsApp
                });
              }

              // Si el subagente preparó un documento (catálogo PDF), lo enviamos.
              // fs.readFileSync() lee el archivo completo en memoria como Buffer.
              // Baileys acepta Buffers directamente para enviar archivos binarios.
              const docResult = (agentResponse as any).document;
              if (docResult) {
                const fileBuffer = fs.readFileSync(docResult.filePath);
                await this.sock.sendMessage(remoteJid, {
                  document: fileBuffer,        // Contenido binario del PDF
                  fileName: docResult.fileName, // Nombre que verá el usuario en WhatsApp
                  mimetype: docResult.mimetype, // Le dice a WhatsApp que es un PDF
                });
              }
            } else {
              // Respuesta de texto plano: la convertimos a string por si fuera otro tipo y la enviamos.
              await this.sock.sendMessage(remoteJid, { text: agentResponse.toString() });
            }
          }

          // Marcamos el mensaje como leído (el doble check azul en WhatsApp).
          // msg.key contiene el identificador único del mensaje para que WhatsApp sepa cuál marcar.
          await this.sock.readMessages([msg.key]);
        } catch (error) {
          // Si algo falla al procesar un mensaje, logueamos el error pero continuamos
          // con el siguiente mensaje del batch para no romper el bot entero.
          this.logger.error('Error procesando mensaje entrante de WhatsApp', error as Error);
        }
      }
    });

    // ─────────────────────────────────────────────────────────────────
    // EVENTO: connection.update
    // Se dispara cada vez que cambia el estado de la conexión con WhatsApp.
    // ─────────────────────────────────────────────────────────────────
    this.sock.ev.on('connection.update', async (update) => {
      // Desestructuramos los campos que nos interesan del update:
      // - connection: estado actual ('open', 'close', 'connecting')
      // - lastDisconnect: info del último cierre de conexión (con el motivo)
      // - qr: string del código QR cuando WhatsApp pide autenticación
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        // Cuando WhatsApp genera un nuevo QR (primera vez o sesión expirada),
        // lo convertimos a arte ASCII y lo imprimimos en la terminal para escanearlo.
        this.logger.log('🚀 ¡Nuevo código QR generado! Escanéalo ahora:');
        const qrString = await qrcode.toString(qr, { type: 'terminal', small: true });
        console.log(qrString);
      }

      if (connection === 'open') {
        // La conexión se estableció correctamente: el bot está listo para recibir y enviar mensajes.
        this.logger.log('✅ ¡Bot Conectado Exitosamente a WhatsApp!');
      }

      if (connection === 'close') {
        // La conexión se cerró. Analizamos el motivo para decidir si reconectar.
        // (lastDisconnect?.error as Boom) castea el error al tipo Boom para leer su statusCode.
        // Si el statusCode es DisconnectReason.loggedOut (401), el usuario cerró sesión manualmente
        // y NO debemos reconectar porque el QR ya no es válido.
        const shouldReconnect = (lastDisconnect?.error as Boom)?.output?.statusCode !== DisconnectReason.loggedOut;
        this.logger.warn(`Conexión cerrada. ¿Intentando reconectar? ${shouldReconnect}`);

        if (shouldReconnect) {
          // Reconectamos llamando de nuevo a connecttoWhatsApp().
          // Esto recrea el socket, registra todos los listeners de nuevo y
          // reutiliza la sesión guardada en /session para no pedir QR otra vez.
          this.connecttoWhatsApp();
        }
      }
    });
  }

  // Extrae el texto legible de cualquier tipo de mensaje de WhatsApp.
  // WhatsApp tiene muchos tipos de mensajes y cada uno guarda el texto en un campo distinto.
  private extractMessageText(message: any): string | null {
    return (
      message.conversation ||                            // Texto plano normal
      message.extendedTextMessage?.text ||               // Texto con formato, enlaces o respuestas
      message.imageMessage?.caption ||                   // Caption de una imagen enviada
      message.videoMessage?.caption ||                   // Caption de un video enviado
      message.buttonsResponseMessage?.selectedButtonId || // Botón seleccionado en un mensaje con botones
      message.listResponseMessage?.title ||              // Opción seleccionada en una lista interactiva
      null                                               // Si ninguno aplica (sticker, audio, etc.) → null
    );
  }

  // Limpia el número de teléfono dejando solo dígitos.
  // Ejemplo: "+57 (300) 123-4567" → "573001234567"
  private normalizePhoneNumber(phoneNumber: string): string {
    // /\D/g es una expresión regular que coincide con todo lo que NO sea un dígito (0-9).
    // .replace() lo reemplaza con '' (cadena vacía), eliminándolo.
    const normalized = phoneNumber.replace(/\D/g, '');

    // Si después de limpiar no queda nada, el número era inválido.
    if (!normalized) {
      throw new BadRequestException('Numero de telefono invalido');
    }

    return normalized;
  }

  // Método para enviar un mensaje de texto desde la API HTTP (Swagger/REST).
  // No lo usa el bot automático: es para que el desarrollador envíe mensajes manualmente.
  async sendMessage(phoneNumber: string, text: string) {
    // Si el socket aún no está inicializado (la app recién arrancó o se desconectó),
    // lanzamos un 503 para no crashear.
    if (!this.sock) {
      throw new ServiceUnavailableException('WhatsApp aun no esta conectado');
    }

    const normalizedPhoneNumber = this.normalizePhoneNumber(phoneNumber);

    // JID (Jabber ID) es el formato interno de WhatsApp para identificar usuarios.
    // Se construye concatenando el número + "@s.whatsapp.net".
    const jid = `${normalizedPhoneNumber}@s.whatsapp.net`;

    await this.sock.sendMessage(jid, { text });
  }

  // Envía una imagen a partir de una URL pública.
  // Baileys descarga la imagen internamente y la reenvía por WhatsApp.
  // caption es opcional: si se omite, se envía la imagen sin texto.
  async sendImage(phoneNumber: string, imageUrl: string, caption?: string) {
    if (!this.sock) throw new ServiceUnavailableException('WhatsApp no conectado');

    const jid = `${this.normalizePhoneNumber(phoneNumber)}@s.whatsapp.net`;

    await this.sock.sendMessage(jid, {
      image: { url: imageUrl }, // Baileys descarga la imagen desde esta URL automáticamente
      caption: caption,         // Texto que aparece debajo de la imagen en el chat
    });
  }

  // Envía un video a partir de una URL pública.
  async sendVideo(phoneNumber: string, videoUrl: string, caption?: string) {
    if (!this.sock) throw new ServiceUnavailableException('WhatsApp no conectado');

    const jid = `${this.normalizePhoneNumber(phoneNumber)}@s.whatsapp.net`;

    await this.sock.sendMessage(jid, {
      video: { url: videoUrl },
      caption: caption,
      gifPlayback: false, // true: se envía en bucle como GIF (sin sonido). false: video normal.
    });
  }

  // Envía un archivo de audio o nota de voz.
  // isPtt (Push To Talk): true = aparece como nota de voz (micrófono azul),
  //                       false = aparece como archivo de audio adjunto.
  async sendAudio(phoneNumber: string, audioUrl: string, isPtt: boolean = true) {
    if (!this.sock) throw new ServiceUnavailableException('WhatsApp no conectado');

    const jid = `${this.normalizePhoneNumber(phoneNumber)}@s.whatsapp.net`;

    await this.sock.sendMessage(jid, {
      audio: { url: audioUrl },
      ptt: isPtt,               // Controla si se muestra como nota de voz o como audio
      mimetype: 'audio/mpeg',   // Tipo MIME del archivo (mp3). Cambiarlo si es ogg/opus.
    });
  }

  // Envía un documento (PDF, Word, etc.) a partir de una URL pública.
  // fileName es el nombre con el que aparecerá el archivo en el chat.
  async sendDocument(phoneNumber: string, docUrl: string, fileName: string) {
    if (!this.sock) throw new ServiceUnavailableException('WhatsApp no conectado');

    const jid = `${this.normalizePhoneNumber(phoneNumber)}@s.whatsapp.net`;

    await this.sock.sendMessage(jid, {
      document: { url: docUrl },
      fileName: fileName,             // Nombre visible del archivo en el chat
      mimetype: 'application/pdf',    // Tipo MIME. Cambiar si es otro formato (ej. 'application/msword')
    });
  }

  // Envía una ubicación geográfica dado latitud y longitud.
  // WhatsApp muestra un mapa interactivo con el pin en esas coordenadas.
  async sendLocation(phoneNumber: string, latitude: number, longitude: number) {
    if (!this.sock) throw new ServiceUnavailableException('WhatsApp no conectado');

    const jid = `${this.normalizePhoneNumber(phoneNumber)}@s.whatsapp.net`;

    await this.sock.sendMessage(jid, {
      location: {
        degreesLatitude: latitude,   // Latitud en grados decimales (ej. 4.7110 para Bogotá)
        degreesLongitude: longitude, // Longitud en grados decimales (ej. -74.0721 para Bogotá)
      }
    });
  }
}

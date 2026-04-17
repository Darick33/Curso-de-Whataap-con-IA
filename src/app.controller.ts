import { BadRequestException, Body, Controller, Get, Post } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AppService } from './app.service';
import { WhatsaapService } from './whatsaap/whatsaap.service';

@ApiTags('App')
@Controller()
export class AppController {
  constructor(
    private readonly appService: AppService,
    private readonly whatsaapService: WhatsaapService,
  ) {}

  @Get()
  getHello(): string {
    return this.appService.getHello();
  }

  @Post('whatsaap/send')
  @ApiOperation({ summary: 'Enviar mensaje de WhatsApp' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['phoneNumber', 'text'],
      properties: {
        phoneNumber: { type: 'string', example: '+57 300 111 2233' },
        text: { type: 'string', example: 'Hola, este mensaje sale desde NestJS' },
      },
    },
  })
  async sendWhatsaapMessage(@Body() body: { phoneNumber: string; text: string }) {
    const { phoneNumber, text } = body;

    if (!phoneNumber || !text) {
      throw new BadRequestException('Debes enviar phoneNumber y text');
    }

    await this.whatsaapService.sendMessage(phoneNumber, text);
    return { ok: true, message: 'Mensaje enviado' };
  }

  @Post('whatsaap/send-image')
  @ApiOperation({ summary: 'Enviar imagen por WhatsApp' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['phoneNumber', 'imageUrl'],
      properties: {
        phoneNumber: { type: 'string', example: '+57 300 111 2233' },
        imageUrl: { type: 'string', example: 'https://picsum.photos/600/400.jpg' },
        caption: { type: 'string', example: 'Mira esta imagen' },
      },
    },
  })
  async sendWhatsaapImage(
    @Body() body: { phoneNumber: string; imageUrl: string; caption?: string },
  ) {
    const { phoneNumber, imageUrl, caption } = body;

    if (!phoneNumber || !imageUrl) {
      throw new BadRequestException('Debes enviar phoneNumber y imageUrl');
    }

    await this.whatsaapService.sendImage(phoneNumber, imageUrl, caption);
    return { ok: true, message: 'Imagen enviada' };
  }

  @Post('whatsaap/send-video')
  @ApiOperation({ summary: 'Enviar video por WhatsApp' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['phoneNumber', 'videoUrl'],
      properties: {
        phoneNumber: { type: 'string', example: '+57 300 111 2233' },
        videoUrl: { type: 'string', example: 'https://www.w3schools.com/html/mov_bbb.mp4' },
        caption: { type: 'string', example: 'Video de prueba' },
      },
    },
  })
  async sendWhatsaapVideo(
    @Body() body: { phoneNumber: string; videoUrl: string; caption?: string },
  ) {
    const { phoneNumber, videoUrl, caption } = body;

    if (!phoneNumber || !videoUrl) {
      throw new BadRequestException('Debes enviar phoneNumber y videoUrl');
    }

    await this.whatsaapService.sendVideo(phoneNumber, videoUrl, caption);
    return { ok: true, message: 'Video enviado' };
  }

  @Post('whatsaap/send-audio')
  @ApiOperation({ summary: 'Enviar audio por WhatsApp' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['phoneNumber', 'audioUrl'],
      properties: {
        phoneNumber: { type: 'string', example: '+57 300 111 2233' },
        audioUrl: { type: 'string', example: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3' },
        isPtt: { type: 'boolean', example: true },
      },
    },
  })
  async sendWhatsaapAudio(
    @Body() body: { phoneNumber: string; audioUrl: string; isPtt?: boolean },
  ) {
    const { phoneNumber, audioUrl, isPtt } = body;

    if (!phoneNumber || !audioUrl) {
      throw new BadRequestException('Debes enviar phoneNumber y audioUrl');
    }

    await this.whatsaapService.sendAudio(phoneNumber, audioUrl, isPtt ?? true);
    return { ok: true, message: 'Audio enviado' };
  }

  @Post('whatsaap/send-document')
  @ApiOperation({ summary: 'Enviar documento por WhatsApp' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['phoneNumber', 'docUrl', 'fileName'],
      properties: {
        phoneNumber: { type: 'string', example: '+57 300 111 2233' },
        docUrl: { type: 'string', example: 'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf' },
        fileName: { type: 'string', example: 'Catalogo.pdf' },
      },
    },
  })
  async sendWhatsaapDocument(
    @Body() body: { phoneNumber: string; docUrl: string; fileName: string },
  ) {
    const { phoneNumber, docUrl, fileName } = body;

    if (!phoneNumber || !docUrl || !fileName) {
      throw new BadRequestException('Debes enviar phoneNumber, docUrl y fileName');
    }

    await this.whatsaapService.sendDocument(phoneNumber, docUrl, fileName);
    return { ok: true, message: 'Documento enviado' };
  }

  @Post('whatsaap/send-location')
  @ApiOperation({ summary: 'Enviar ubicacion por WhatsApp' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['phoneNumber', 'latitude', 'longitude'],
      properties: {
        phoneNumber: { type: 'string', example: '+57 300 111 2233' },
        latitude: { type: 'number', example: 4.60971 },
        longitude: { type: 'number', example: -74.08175 },
      },
    },
  })
  async sendWhatsaapLocation(
    @Body() body: { phoneNumber: string; latitude: number; longitude: number },
  ) {
    const { phoneNumber, latitude, longitude } = body;

    if (!phoneNumber || latitude === undefined || longitude === undefined) {
      throw new BadRequestException('Debes enviar phoneNumber, latitude y longitude');
    }

    await this.whatsaapService.sendLocation(phoneNumber, latitude, longitude);
    return { ok: true, message: 'Ubicacion enviada' };
  }
}

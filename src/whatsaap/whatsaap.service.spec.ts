import { Test, TestingModule } from '@nestjs/testing';
import { WhatsaapService } from './whatsaap.service';

describe('WhatsaapService', () => {
  let service: WhatsaapService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [WhatsaapService],
    }).compile();

    service = module.get<WhatsaapService>(WhatsaapService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});

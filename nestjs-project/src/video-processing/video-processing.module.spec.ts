import { Test } from '@nestjs/testing';
import { FfmpegService } from './ffmpeg.service';
import { VideoProcessingModule } from './video-processing.module';

describe('VideoProcessingModule', () => {
  it('should compile and export FfmpegService', async () => {
    const module = await Test.createTestingModule({
      imports: [VideoProcessingModule],
    }).compile();

    expect(module.get(FfmpegService)).toBeInstanceOf(FfmpegService);
    await module.close();
  });
});

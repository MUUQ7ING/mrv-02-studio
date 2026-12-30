import { registerRoot } from 'remotion';
import { createRemotionRoot } from './Root';

registerRoot(createRemotionRoot({
  output_sequence_name: '',
  resolution: { width: 1920, height: 1080 },
  fps: 60,
  index_order: 'asc',
  intro: { enabled: false, text: '', auto_duration: false, duration: 0, bg_mode: 'black', bg_image: '' },
  transition: { video_style: 'none', video_duration: 0, audio_duration: 0, bass_swap: false, audio_style: 'equal_power', sfx: 'none' },
  songs: [],
}));

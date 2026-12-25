import { registerRoot } from 'remotion';
import defaultPlaylist from '../../playlist.example.json';
import { createRemotionRoot } from './Root';
import type { PlaylistConfig } from './types';

registerRoot(createRemotionRoot(defaultPlaylist as unknown as PlaylistConfig));

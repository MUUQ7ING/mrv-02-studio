import React from 'react';
import { Composition, type CalculateMetadataFunction } from 'remotion';
import { PlaylistVideo } from './components/PlaylistVideo';
import type { PlaylistConfig, PlaylistVideoProps } from './types';
import { getPlaylistDurationFrames } from './utils/segments';

const calculateMetadata: CalculateMetadataFunction<PlaylistVideoProps> = ({
  props,
}) => {
  const pl = props.playlist;
  const fps = pl.fps || 60;
  const width = pl.resolution?.width || 1920;
  const height = pl.resolution?.height || 1080;

  return {
    durationInFrames: getPlaylistDurationFrames(pl, fps),
    fps,
    width,
    height,
  };
};

export const createRemotionRoot = (defaultPlaylist: PlaylistConfig): React.FC => function RemotionRoot() {
  return (
    <Composition
      id="MusicRecVideo"
      component={PlaylistVideo}
      durationInFrames={60 * 30}
      fps={60}
      width={1920}
      height={1080}
      calculateMetadata={calculateMetadata}
      defaultProps={{
        playlist: defaultPlaylist,
      }}
    />
  );
};

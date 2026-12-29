export interface MediaMetadata {
  /** `mp4`, `webm`, or the name of a container that is not accepted. */
  container: string;
  durationSeconds: number;
  /** Displayed size, after rotation and pixel aspect ratio. */
  width: number;
  height: number;
  videoCodec: string;
  audioCodec: string | null;
  /** Bits per second. */
  bitrate: number | null;
}

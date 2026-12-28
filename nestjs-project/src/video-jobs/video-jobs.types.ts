export interface ProcessVideoJobData {
  videoId: string;
}

/** `live` covers every job that can still run: waiting, active or delayed. */
export type VideoJobStatus = 'missing' | 'live' | 'failed';

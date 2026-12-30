/**
 * Block reveal cadence: buffer streamed text and show the accumulated piece as
 * one whole block roughly every 0.1 seconds, letting the entire block fade in
 * from transparent to the text colour. The final remainder flushes on settle.
 */
export const STREAM_BLOCK_INTERVAL_MS = 100;
export const STREAM_BLOCK_FADE_MS = 500;

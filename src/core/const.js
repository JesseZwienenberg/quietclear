export const SR = 48000;
export const HOP = 480;            // 10 ms: one frame everywhere in the app
export const FPS = SR / HOP;
export const TILE = 1000;          // noise is learned per 10 s tile
export const BLOCK = 3000;         // work is split into 30 s blocks
export const PRE = 300, POST = 200; // context read around a block, in frames
export const N_LONG = 1920;        // 40 ms window: noise profile and spectral cleaner
export const BINS = N_LONG / 2 + 1;
export const EBANDS = 40;
export const XF = 24000;           // half a second of overlap stored with each block for a seamless join
export const T_SIL = 0, T_SND = 1, T_TALK = 2;

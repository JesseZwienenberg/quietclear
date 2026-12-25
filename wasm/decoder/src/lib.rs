//! AAC-LC and MP3 packet decoder with a plain C interface, for browsers without WebCodecs.
use symphonia_codec_aac::AacDecoder;
use symphonia_bundle_mp3::MpaDecoder;
use symphonia_core::audio::layouts;
use symphonia_core::codecs::audio::{well_known::{CODEC_ID_AAC, CODEC_ID_MP3}, AudioCodecParameters, AudioDecoder, AudioDecoderOptions};
use symphonia_core::packet::Packet;
use symphonia_core::units::{Duration, Timestamp};

pub struct Dec { inner: Box<dyn AudioDecoder>, out: Vec<f32>, channels: u32, rate: u32 }

#[no_mangle]
pub extern "C" fn alloc(n: usize) -> *mut u8 { let mut v = Vec::<u8>::with_capacity(n); let p = v.as_mut_ptr(); std::mem::forget(v); p }

/// # Safety
/// `p` must come from `alloc(n)`.
#[no_mangle]
pub unsafe extern "C" fn dealloc(p: *mut u8, n: usize) { drop(Vec::from_raw_parts(p, 0, n)); }

/// kind: 0 = AAC, 1 = MP3. Returns null when the stream type is not supported.
/// # Safety
/// `extra` must point at `len` readable bytes.
#[no_mangle]
pub unsafe extern "C" fn dec_new(kind: u32, rate: u32, channels: u32, extra: *const u8, len: usize) -> *mut Dec {
    let mut p = AudioCodecParameters::new();
    p.for_codec(if kind == 0 { CODEC_ID_AAC } else { CODEC_ID_MP3 }).with_sample_rate(rate)
        .with_channels(if channels > 1 { layouts::CHANNEL_LAYOUT_STEREO } else { layouts::CHANNEL_LAYOUT_MONO });
    if len > 0 { p.with_extra_data(std::slice::from_raw_parts(extra, len).to_vec().into_boxed_slice()); }
    let o = AudioDecoderOptions::default();
    let inner: Option<Box<dyn AudioDecoder>> = if kind == 0 {
        AacDecoder::try_new(&p, &o).ok().map(|d| Box::new(d) as _)
    } else {
        MpaDecoder::try_new(&p, &o).ok().map(|d| Box::new(d) as _)
    };
    match inner { Some(inner) => Box::into_raw(Box::new(Dec { inner, out: Vec::new(), channels, rate })), None => std::ptr::null_mut() }
}

/// Decode one packet. Returns frames (interleaved float output), or -1 on a damaged packet.
/// # Safety
/// `d` from `dec_new`, `p` readable for `n` bytes.
#[no_mangle]
pub unsafe extern "C" fn dec_run(d: *mut Dec, p: *const u8, n: usize) -> i32 {
    let d = &mut *d;
    let pkt = Packet::new(0, Timestamp::new(0), Duration::new(0), std::slice::from_raw_parts(p, n).to_vec());
    match d.inner.decode(&pkt) {
        Ok(b) => {
            d.channels = b.spec().channels().count() as u32;
            d.rate = b.spec().rate();
            let f = b.frames();
            b.copy_to_vec_interleaved(&mut d.out);
            f as i32
        }
        Err(_) => -1,
    }
}
#[no_mangle]
pub unsafe extern "C" fn dec_out(d: *mut Dec) -> *const f32 { (*d).out.as_ptr() }
#[no_mangle]
pub unsafe extern "C" fn dec_channels(d: *mut Dec) -> u32 { (*d).channels }
#[no_mangle]
pub unsafe extern "C" fn dec_rate(d: *mut Dec) -> u32 { (*d).rate }
#[no_mangle]
pub unsafe extern "C" fn dec_free(d: *mut Dec) { drop(Box::from_raw(d)); }

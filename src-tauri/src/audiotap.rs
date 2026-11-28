//! 0.25: listening to this PC's sound, for the island's live captions: the lyrics of the music playing
//! and the live transcript of a call. Two sources:
//!   "system"  what comes out of the speakers (the other people on a call, the song), through Windows'
//!             loopback capture of the default output device
//!   "mic"     your microphone (you, on a call)
//! Windows converts both to 16 kHz mono 16-bit (what Whisper hears), so no resampling happens here.
//! The web layer takes what has been heard every few seconds (`audio_tap_take`) and turns it into text
//! with Lotus's own Whisper. Nothing is saved to disk here, and nothing leaves the PC.
//! It only runs after the user says yes on the island (and asks the user to tell everyone on a call).
//! Other systems answer with a plain "Windows only for now" message.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

pub const RATE: usize = 16_000;
/// At most this much unheard sound is kept per source (a slow PC drops the oldest, not the newest).
const KEEP_SECS: usize = 60;

struct Tap {
    stop: Arc<AtomicBool>,
    threads: Vec<std::thread::JoinHandle<()>>,
}

static TAP: Mutex<Option<Tap>> = Mutex::new(None);
static SYSTEM: Mutex<Vec<i16>> = Mutex::new(Vec::new());
static MIC: Mutex<Vec<i16>> = Mutex::new(Vec::new());

fn buffer(source: &str) -> Option<&'static Mutex<Vec<i16>>> {
    match source {
        "system" => Some(&SYSTEM),
        "mic" => Some(&MIC),
        _ => None,
    }
}

/// Adds samples to a buffer, keeping only the newest `KEEP_SECS`.
pub fn push_capped(buf: &mut Vec<i16>, samples: &[i16]) {
    buf.extend_from_slice(samples);
    let cap = RATE * KEEP_SECS;
    if buf.len() > cap {
        let extra = buf.len() - cap;
        buf.drain(..extra);
    }
}

fn stop_all() {
    let tap = TAP.lock().ok().and_then(|mut t| t.take());
    if let Some(t) = tap {
        t.stop.store(true, Ordering::SeqCst);
        for h in t.threads {
            let _ = h.join();
        }
    }
    for b in [&SYSTEM, &MIC] {
        if let Ok(mut v) = b.lock() {
            v.clear();
        }
    }
}

/// Starts listening to `sources` ("system", "mic"). Fails with a plain message when a source can't start.
#[tauri::command]
pub async fn audio_tap_start(sources: Vec<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || start(sources)).await.map_err(|e| e.to_string())?
}

fn start(sources: Vec<String>) -> Result<(), String> {
    stop_all();
    if sources.is_empty() {
        return Ok(());
    }
    #[cfg(not(windows))]
    {
        Err("Listening to this computer's sound works on Windows for now.".into())
    }
    #[cfg(windows)]
    {
        let stop = Arc::new(AtomicBool::new(false));
        let mut threads = Vec::new();
        for src in sources {
            let Some(buf) = buffer(&src) else { continue };
            let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
            let stop2 = stop.clone();
            let system = src == "system";
            let h = std::thread::Builder::new()
                .name(format!("audio-tap-{src}"))
                .spawn(move || win::run(system, stop2, tx, buf))
                .map_err(|e| e.to_string())?;
            threads.push(h);
            match rx.recv_timeout(std::time::Duration::from_secs(3)) {
                Ok(Ok(())) => {}
                Ok(Err(e)) => {
                    stop.store(true, Ordering::SeqCst);
                    for h in threads {
                        let _ = h.join();
                    }
                    return Err(e);
                }
                Err(_) => {
                    stop.store(true, Ordering::SeqCst);
                    return Err("Windows didn't start the sound capture in time. Try again.".into());
                }
            }
        }
        if let Ok(mut t) = TAP.lock() {
            *t = Some(Tap { stop, threads });
        }
        Ok(())
    }
}

/// Everything heard from `source` since the last call, as 16 kHz mono 16-bit little-endian samples.
#[tauri::command]
pub fn audio_tap_take(source: String) -> tauri::ipc::Response {
    let samples = buffer(&source).and_then(|b| b.lock().ok().map(|mut v| std::mem::take(&mut *v))).unwrap_or_default();
    let mut bytes = Vec::with_capacity(samples.len() * 2);
    for s in samples {
        bytes.extend_from_slice(&s.to_le_bytes());
    }
    tauri::ipc::Response::new(bytes)
}

#[tauri::command]
pub async fn audio_tap_stop() {
    let _ = tauri::async_runtime::spawn_blocking(stop_all).await;
}

#[cfg(windows)]
mod win {
    use super::push_capped;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc::Sender;
    use std::sync::{Arc, Mutex};
    use windows::Win32::Media::Audio::{
        eCapture, eCommunications, eConsole, eRender, IAudioCaptureClient, IAudioClient, IMMDeviceEnumerator, MMDeviceEnumerator, AUDCLNT_BUFFERFLAGS_SILENT,
        AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM, AUDCLNT_STREAMFLAGS_LOOPBACK, AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY, WAVEFORMATEX, WAVE_FORMAT_PCM,
    };
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED};

    pub fn run(system: bool, stop: Arc<AtomicBool>, ready: Sender<Result<(), String>>, buf: &'static Mutex<Vec<i16>>) {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let what = if system { "this PC's sound" } else { "the microphone" };
            let started = (|| -> windows::core::Result<(IAudioClient, IAudioCaptureClient)> {
                let en: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
                let dev = if system { en.GetDefaultAudioEndpoint(eRender, eConsole)? } else { en.GetDefaultAudioEndpoint(eCapture, eCommunications)? };
                let client: IAudioClient = dev.Activate(CLSCTX_ALL, None)?;
                let fmt = WAVEFORMATEX {
                    wFormatTag: WAVE_FORMAT_PCM as u16,
                    nChannels: 1,
                    nSamplesPerSec: super::RATE as u32,
                    nAvgBytesPerSec: super::RATE as u32 * 2,
                    nBlockAlign: 2,
                    wBitsPerSample: 16,
                    cbSize: 0,
                };
                let mut flags = AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
                if system {
                    flags |= AUDCLNT_STREAMFLAGS_LOOPBACK;
                }
                // A one-second buffer, read every 30 ms.
                client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 10_000_000, 0, &fmt, None)?;
                let cap: IAudioCaptureClient = client.GetService()?;
                client.Start()?;
                Ok((client, cap))
            })();
            let (client, cap) = match started {
                Ok(c) => {
                    let _ = ready.send(Ok(()));
                    c
                }
                Err(e) => {
                    let _ = ready.send(Err(format!("Couldn't listen to {what}: {}", e.message())));
                    CoUninitialize();
                    return;
                }
            };
            let mut chunk: Vec<i16> = Vec::with_capacity(4096);
            while !stop.load(Ordering::SeqCst) {
                std::thread::sleep(std::time::Duration::from_millis(30));
                chunk.clear();
                loop {
                    let n = match cap.GetNextPacketSize() {
                        Ok(n) => n,
                        Err(_) => break,
                    };
                    if n == 0 {
                        break;
                    }
                    let mut data: *mut u8 = std::ptr::null_mut();
                    let mut frames = 0u32;
                    let mut flags = 0u32;
                    if cap.GetBuffer(&mut data, &mut frames, &mut flags, None, None).is_err() {
                        break;
                    }
                    if flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32) != 0 || data.is_null() {
                        chunk.extend(std::iter::repeat(0i16).take(frames as usize));
                    } else {
                        chunk.extend_from_slice(std::slice::from_raw_parts(data as *const i16, frames as usize));
                    }
                    let _ = cap.ReleaseBuffer(frames);
                }
                if !chunk.is_empty() {
                    if let Ok(mut b) = buf.lock() {
                        push_capped(&mut b, &chunk);
                    }
                }
            }
            let _ = client.Stop();
            drop(cap);
            drop(client);
            CoUninitialize();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{push_capped, KEEP_SECS, RATE};

    #[test]
    fn keeps_only_the_newest_minute() {
        let mut b = Vec::new();
        push_capped(&mut b, &vec![1i16; RATE * KEEP_SECS]);
        push_capped(&mut b, &[2i16; 10]);
        assert_eq!(b.len(), RATE * KEEP_SECS);
        assert_eq!(b[b.len() - 1], 2);
        assert_eq!(b[0], 1);
    }
}

// The microphone: a take recorded with MediaRecorder, its level for the meter, and at the end a 16 kHz
// mono WAV, which is all Homebrew's whisper-cli reads (it's built without ffmpeg).

export type Mic = { id: string; label: string };

/** The inputs, without the browser's own "default" and "communications" aliases; names are '' before the mic is allowed */
export async function listMics(): Promise<{ mics: Mic[]; defaultLabel: string }> {
  const devices = (await navigator.mediaDevices?.enumerateDevices?.()) ?? [];
  const inputs = devices.filter((device) => device.kind === 'audioinput');
  // Chrome names the alias "Default - MacBook Pro Microphone"
  const alias = inputs.find((device) => device.deviceId === 'default');
  const defaultLabel = alias?.label.replace(/^Default\s*-\s*/, '') ?? '';
  const mics = inputs
    .filter((device) => device.deviceId && device.deviceId !== 'default' && device.deviceId !== 'communications')
    .map((device) => ({ id: device.deviceId, label: device.label }));
  return { mics, defaultLabel };
}

/** What a failed getUserMedia means for the reader */
export function micError(error: unknown): { text: string; blocked: 'denied' | 'missing' | null } {
  const name = (error as { name?: string } | null)?.name ?? '';
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return {
      text: 'The microphone is blocked. Allow it for this page in the browser (the icon in the address bar), and check System Settings → Privacy & Security → Microphone.',
      blocked: 'denied',
    };
  if (name === 'NotFoundError' || name === 'OverconstrainedError')
    return { text: 'No microphone found.', blocked: 'missing' };
  if (name === 'NotReadableError') return { text: 'Another app is using the microphone.', blocked: null };
  return { text: `The microphone didn't start: ${(error as Error)?.message ?? String(error)}`, blocked: null };
}

const CONSTRAINTS = { echoCancellation: true, noiseSuppression: false, autoGainControl: true };

export type Take = { wav: Blob; seconds: number; heard: boolean };

export type Recording = {
  /** Stops and turns the take into a WAV */
  stop(): Promise<Take>;
  /** Stops and throws it away */
  cancel(): void;
};

/**
 * Starts recording from `deviceId` (null: the system default). `onLevel` gets 0–1 about 30 times a
 * second; `onEnded` fires when the device goes away mid-take.
 */
export async function startRecording(
  deviceId: string | null,
  onLevel: (level: number) => void,
  onEnded: () => void,
): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: deviceId ? { ...CONSTRAINTS, deviceId: { exact: deviceId } } : CONSTRAINTS,
  });
  const chunks: Blob[] = [];
  const recorder = new MediaRecorder(stream);
  recorder.ondataavailable = (event) => {
    if (event.data.size) chunks.push(event.data);
  };
  const stopped = new Promise<void>((resolve) => recorder.addEventListener('stop', () => resolve(), { once: true }));
  recorder.start(250);

  const context = new AudioContext();
  const analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  context.createMediaStreamSource(stream).connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  const meter = setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const sample of samples) sum += sample * sample;
    // speech sits around 0.02–0.2 RMS: stretched so it fills the meter
    onLevel(Math.min(1, Math.sqrt(sum / samples.length) * 6));
  }, 33);

  let done = false;
  const release = (): void => {
    if (done) return;
    done = true;
    clearInterval(meter);
    for (const track of stream.getTracks()) track.stop();
    void context.close();
  };
  for (const track of stream.getAudioTracks()) track.addEventListener('ended', () => !done && onEnded());

  return {
    async stop() {
      if (recorder.state !== 'inactive') recorder.stop();
      await stopped;
      release();
      return toWav(new Blob(chunks, { type: recorder.mimeType }));
    },
    cancel() {
      if (recorder.state !== 'inactive') recorder.stop();
      release();
    },
  };
}

const RATE = 16_000;
/** Below this RMS over 30 ms, it's the room, not a voice */
const SPEECH_RMS = 0.01;

async function toWav(recorded: Blob): Promise<Take> {
  const context = new AudioContext();
  let decoded: AudioBuffer;
  try {
    decoded = await context.decodeAudioData(await recorded.arrayBuffer());
  } finally {
    void context.close();
  }
  const length = Math.max(1, Math.ceil(decoded.duration * RATE));
  // the browser resamples, and mixes down to one channel
  const offline = new OfflineAudioContext(1, length, RATE);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start();
  const pcm = (await offline.startRendering()).getChannelData(0);
  return { wav: encodeWav(pcm), seconds: pcm.length / RATE, heard: hasSpeech(pcm) };
}

/** Any 30 ms window above the room's level */
export function hasSpeech(pcm: Float32Array): boolean {
  const window = Math.round(RATE * 0.03);
  for (let start = 0; start + window <= pcm.length; start += window) {
    let sum = 0;
    for (let at = start; at < start + window; at++) sum += pcm[at]! * pcm[at]!;
    if (Math.sqrt(sum / window) > SPEECH_RMS) return true;
  }
  return false;
}

/** 16-bit PCM WAV, 16 kHz mono, a 44-byte header (cli/whisper.ts checks exactly this) */
export function encodeWav(pcm: Float32Array): Blob {
  const buffer = new ArrayBuffer(44 + pcm.length * 2);
  const view = new DataView(buffer);
  const text = (at: number, value: string) => {
    for (let index = 0; index < value.length; index++) view.setUint8(at + index, value.charCodeAt(index));
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + pcm.length * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, pcm.length * 2, true);
  for (let index = 0; index < pcm.length; index++) {
    const sample = Math.max(-1, Math.min(1, pcm[index]!));
    view.setInt16(44 + index * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

// Sons curtos sintetizados via WebAudio (sem arquivos): entrar/sair da
// voz, mute/unmute, mensagem e menção, no espírito dos samples do Discord.
let ctx: AudioContext | null = null;
let volume = Number(localStorage.getItem('calvos-sound-volume') ?? '0.5');

export function setSoundVolume(v: number) {
  volume = Math.max(0, Math.min(1, v));
  localStorage.setItem('calvos-sound-volume', String(volume));
}
export function getSoundVolume() { return volume; }

function tone(freq: number, start: number, dur: number, type: OscillatorType = 'sine') {
  if (!ctx || volume <= 0) return;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.value = freq;
  const t = ctx.currentTime + start;
  gain.gain.setValueAtTime(0, t);
  gain.gain.linearRampToValueAtTime(volume * 0.25, t + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(gain).connect(ctx.destination);
  osc.start(t);
  osc.stop(t + dur + 0.05);
}

function ensureCtx() {
  if (!ctx) ctx = new AudioContext();
  if (ctx.state === 'suspended') void ctx.resume();
}

export type SoundName = 'join' | 'leave' | 'mute' | 'unmute' | 'message' | 'mention' | 'ring';
export function playSound(name: SoundName) {
  try {
    ensureCtx();
    switch (name) {
      case 'join': tone(523, 0, 0.12); tone(784, 0.09, 0.16); break;
      case 'leave': tone(784, 0, 0.12); tone(523, 0.09, 0.16); break;
      case 'mute': tone(392, 0, 0.1, 'triangle'); tone(311, 0.08, 0.12, 'triangle'); break;
      case 'unmute': tone(311, 0, 0.1, 'triangle'); tone(392, 0.08, 0.12, 'triangle'); break;
      case 'message': tone(880, 0, 0.09); break;
      case 'mention': tone(988, 0, 0.1); tone(1319, 0.1, 0.14); break;
      case 'ring': tone(740, 0, 0.18); tone(988, 0.2, 0.22); tone(740, 0.45, 0.18); tone(988, 0.65, 0.22); break;
    }
  } catch { /* som é opcional */ }
}

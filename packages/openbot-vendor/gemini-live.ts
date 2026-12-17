export {
  GeminiLiveVoice,
  geminiLiveSetup,
  type GeminiLiveFetch,
  type GeminiLiveVoiceHooks,
} from "./src/backend/agent/gemini-live-voice";
export {
  createVoiceAudioPreferenceStore,
  voiceAudioControl,
  type VoiceAudioControl,
} from "./src/main/voice-audio-preference-store";
export { speechTextFromMarkdown } from "./packages/contracts/src/speech-text";

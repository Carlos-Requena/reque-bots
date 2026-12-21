# Voice calls and dictation

## Entry Points
- **Contracts and reply format**: `packages/shared/src/voice.ts`
- **Local engines**: `packages/providers/src/voice.ts`, `packages/providers/src/voice-engine.ts`
- **Characters and prompts on disk**: `packages/providers/src/voice-registry.ts`
- **Speech and conversion providers**: `packages/providers/src/voice-providers.ts`
- **Daemon routes**: `apps/daemon/src/voice-routes.ts`
- **Prompt**: `packages/control-plane/src/prompt.ts`
- **Client pipeline**: `apps/client/src/voice/audio.ts`, `apps/client/src/voice/devices.ts`, `apps/client/src/voice/call.ts`, `apps/client/src/voice/useVoice.ts`
- **Call and dictation UI**: `apps/client/src/App.tsx`, `apps/client/src/Chat.tsx`, `apps/client/src/VoiceCall.tsx`, `apps/client/src/VoiceControls.tsx`, `apps/client/src/avatar/VideoAvatar.tsx`, `apps/client/src/avatar/speechPause.ts`, `apps/client/src/style.css`

## What it does

Talk to a companion hands-free, or dictate a message, with speech recognised and synthesised only on the owner's Mac.

1. **Listen.** The client opens the microphone with echo cancellation. An energy voice-activity detector with an adaptive noise floor cuts each utterance (120 ms to start, 750 ms of quiet to end, at least 350 ms, at most 30 s). The audio is resampled to 16 kHz mono PCM16 WAV.
2. **Transcribe.** `POST /api/voice/transcribe` sends base64 WAV (up to 6 MiB, about 3 minutes) to `whisper-server` (whisper.cpp, `ggml-large-v3-turbo-q5_0`). Spanish, English and Japanese are detected automatically. Warm transcription takes about 1.2 s.
3. **Reply.** The call sends the text as a normal chat turn with `voice: { character }`. The control plane then adds rules that make the bot answer in three lines: `[EMOTION]` (one of the 33 `AVATAR_EMOTIONS` tags, such as `neutral`, `celebrate`, `furious` or `cry`; an unknown tag becomes `neutral`), `[JP]` (natural spoken Japanese, 1–3 sentences, English words in katakana) and `[ES]` (Spanish subtitles). The turn, its tool activity and approvals appear in the chat as usual. The stream stays raw, but history keeps only the `[ES]` display text (`voiceSubtitle`), without tags or action blocks, so later prompts never see them. A reply without tags keeps its text, minus action blocks. A reply with no text left is stored as `(no output)`. A reply that asks for a private file or page keeps that `actionKind`, so guests see only a placeholder.
4. **Speak.** `createVoiceReplyParser` reads the stream. Each Japanese sentence goes to `POST /api/voice/speak` as soon as it ends, while subtitles stream. VOICEVOX synthesises the next sentence while the current one plays. `voiceStyleForEmotion` reduces the tag to one of the four VOICEVOX styles below (for example `celebrate` → happy, `furious` → annoyed, `cry` → shy, `curious` → neutral), so `POST /api/voice/speak` still accepts only those four. Playback runs through an `AnalyserNode`. `useSpeechPause` reads its RMS level to close the companion's mouth during pauses in speech; pass `speechPauseDetection = false` to `useVoiceCall` to turn this off.
5. **Dictate.** `useDictation` records until the user stops, then transcribes into the composer.

| Companion | VOICEVOX voice | neutral / happy / shy / annoyed styles |
| --- | --- | --- |
| Azusa | 春日部つむぎ, 雨晴はう | 8 / 8 / 10 / 8 |
| Mihari | 九州そら | 16 / 15 / 19 / 18 |
| Mahiro | あんこもん | 116 / 113 / 117 / 114 |
| Mio | 春歌ナナ | 54 / 54 / 54 / 54 |

Azusa's base avoids whispered styles, because RVC needs a stable pitch. Other 3D models use Azusa's voice. A call with Mio falls back to Azusa only if the Mac's `characters.json` has no `mio`.

## Characters and voice conversion

`VoiceCharacterRegistry` reads `~/.requena-bots/voice/characters.json` (contract: `VoiceCharactersFileSchema`). Add or tune a character there; edits apply on the next request, without a restart. If the file does not exist, the daemon uses `DEFAULT_VOICE_CHARACTERS_FILE`: the four characters above with RVC off. If the file or a link to it is broken, voice requests fail and the status says why.

- `system_prompt_file` (normally `prompts/<id>.txt`) replaces the persona in the prompt and may hold tone examples. The emotion list, the `[JP]` and `[ES]` rules and the action block rule always follow it. Without that file, the bot uses `persona`.
- Relative paths start at the folder of `characters.json`. Every path must stay inside that folder, links included.

`speak()` picks one route per character:

1. `fallback_direct_tts.enabled`: `GptSovitsTtsProvider` posts to `/tts` on your GPT-SoVITS server and returns its WAV. VOICEVOX and RVC are not used.
2. Otherwise `VoicevoxTtsProvider` makes the base speech. If `rvc.enabled`, `RvcVoiceConverter` changes its timbre; if not, the base speech is returned untouched. Both speech providers implement `TTSProvider`, and the converter implements `VoiceConverter`.

The converter talks to a persistent RVC worker: `GET /health`, `POST /load` with `character_id`, `pth_path` and `index_path` (empty if there is none), and `POST /convert` with the WAV as the body and the RVC settings in the query. This repository does not ship that worker yet. One queue runs every load and conversion. The model loads again only when the character, its files or the managed worker process change, or after a failure. If you restart your own `REQUENA_RVC_URL` server, the first phrase may fail before the model loads again.

If RVC fails, the phrase fails with a clear error. With `REQUENA_RVC_FALLBACK_TO_BASE=1` the base voice plays instead, and the converter status reports it. The status checks the RVC setup and model files live, so a repair shows at once. A worker failure marks only its own character, until RVC works again or you switch to a character without RVC. A phrase that fails does not change the active character.

| Variable | Use |
| --- | --- |
| `REQUENA_VOICE_CHARACTERS_FILE` | Another path for `characters.json` |
| `REQUENA_RVC_URL` | An RVC worker that is already running; it wins over the command |
| `REQUENA_RVC_COMMAND` | The executable to start on first use, with `--host 127.0.0.1 --port <port>`. No arguments; a relative path starts at `REQUENA_RVC_DIR` |
| `REQUENA_RVC_DIR` | Working folder of that command |
| `REQUENA_RVC_FALLBACK_TO_BASE` | `1` plays the base voice when RVC fails |

RVC and GPT-SoVITS addresses must be `http://` on loopback, without a user, password, query or fragment, and redirects are refused, so audio cannot leave the Mac.

`GET /api/voice/characters` lists each character with its readiness. `POST /api/voice/character` with `{ "character": "<id>" }` loads its model ahead of time; one caller may run one switch at a time. When a call starts, the client loads its voice without delaying the microphone; only a call with Mio reads the list first. Ending or restarting a call cancels a load or a turn that has not been sent yet.

## In chat

- Tap **Call** in the header to check the Mac's voice engines and request microphone access. The [saved companion](ralsei-3d-and-animated-bots.md) fills the screen, shows the reply's emotion and offers with `Ofrecer.mp4` while this bot waits for an approval. The current Spanish subtitle appears above the spoken Japanese line, with a **JP** toggle to show or hide the Japanese captions.
- **Mute** pauses listening. **Type** mutes the mic until you close the keyboard, restoring the previous mute setting. **Interrupt** stops the current reply. **End call** or Escape returns to chat.
- A soft glow behind the captions follows the call: its color comes from the reply's voice style (neutral, happy, shy or annoyed) and its height from the phase (`data-emotion` and `data-phase` on the call surface). Reduced motion keeps the color and size changes without movement.
- Expand **Activity** for this conversation's pending approvals and five latest tool results or handoffs. It opens alongside the companion on wide desktops. Rich tool artifacts render compact cards (consulted bot cameos, plans, choices enabled only while listening, pages, files and diagrams), generic tool outputs show readable summaries with raw JSON tucked inside closed **Technical details**, and the collapsed header shows a human summary.
- Tap the composer microphone to dictate, then tap Stop to insert the transcript at the cursor or replace the selection. Review the draft before sending. Cancel discards the recording. Dictation only requires Whisper.

## Engines

The daemon starts each engine on first use, on a free loopback port, in its own process group, with the provider environment allowlist. A crashed engine restarts on the next request, and closing the daemon stops them. `GET /api/voice/status` reports whether each one is installed and running, plus the RVC converter and the active character. Defaults, overridable with `REQUENA_WHISPER_SERVER`, `REQUENA_WHISPER_MODEL` and `REQUENA_VOICEVOX_DIR`:

- `whisper-server` from Homebrew `whisper-cpp`, with the model in `~/.requena-bots/voice/whisper/`.
- The native VOICEVOX engine 0.26.2 for Apple Silicon in `~/.requena-bots/voice/voicevox/macos-arm64/`. No Docker is needed. Credit the voices as "VOICEVOX:<character>" wherever they are published.

The voice routes follow the chat routes: any authenticated caller, including a paired iPhone, may use them. Audio never leaves the Mac. The app asks for the microphone through `NSMicrophoneUsageDescription` on macOS and iOS.

Limits:
- The daemon admits at most 2 transcriptions and 4 syntheses at once. One caller (a bearer token) gets 1 and 2 of them. It checks this before reading the body and answers 429 rather than queueing.
- Engine requests time out after 30 s.
- WAV uploads must be whole, untruncated PCM frames.
- A call cuts an utterance at 30 s, pauses included. Dictation keeps at most 170 s.

The client synthesises one sentence at a time, the next while the current one plays. Interrupt silences the reply and ignores the rest of its stream, but lets the daemon finish that turn. The next utterance waits for it instead of hitting a busy session. Ending the call aborts the stream. An engine that dies, even by a signal, restarts on the next request. Closing the daemon waits for its engines to exit, escalating from SIGTERM to SIGKILL. An action block in a voice reply is never spoken or subtitled.

## Verification

`apps/client/src/VoiceCall.test.tsx` checks the saved model, the companion's emotion, speech-pause and approval signals, subtitles, microphone states, activity, setup hints and draft insertion. On iPhone, check both themes, the keyboard and safe areas. On desktop, tab through the call and press Escape to return focus to chat.

Run `pnpm check`. `packages/shared/src/voice.test.ts` streams replies in several chunk sizes. `packages/providers/src/voice.test.ts` starts stand-in engines, transcribes and synthesises, and checks that they stop. It also covers `characters.json`, prompts, RVC and GPT-SoVITS with fake servers. `apps/daemon/src/voice-routes.test.ts` covers authentication, size limits and error mapping. `apps/client/src/voice/voice.test.ts` drives a whole call with fakes, including mute, empty transcripts and interruption. For a live check, start a daemon with a scratch database, call `/api/voice/speak` for each companion, convert the WAV to 16 kHz and transcribe it back. Microphone capture inside the Tauri app and on iPhone must be checked by hand.

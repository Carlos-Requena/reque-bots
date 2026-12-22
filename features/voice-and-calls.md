# Voice calls and dictation

## Entry Points
- **Contracts and reply format**: `packages/shared/src/voice.ts`
- **Local engines**: `packages/providers/src/voice.ts`, `packages/providers/src/voice-engine.ts`
- **Characters and prompts on disk**: `packages/providers/src/voice-registry.ts`
- **Speech and conversion providers**: `packages/providers/src/voice-providers.ts`
- **Python workers**: `scripts/rvc-worker/server.py`, `scripts/rvc-worker/rvc_models.py`, `scripts/fish-worker/server.py`
- **Daemon routes**: `apps/daemon/src/voice-routes.ts`
- **Prompt**: `packages/control-plane/src/prompt.ts`
- **Client pipeline**: `apps/client/src/voice/audio.ts`, `apps/client/src/voice/devices.ts`, `apps/client/src/voice/call.ts`, `apps/client/src/voice/timeline.ts` (what was said and when), `apps/client/src/voice/useVoice.ts`
- **Cards of the call**: `apps/client/src/callCards.ts`, `apps/client/src/ChatBlocks.tsx`, `apps/client/src/MailCard.tsx`, `apps/client/src/ResultCard.tsx`, `apps/client/src/AppCard.tsx`, `apps/client/src/ChatLink.tsx`, `apps/client/src/Directo.test.tsx`
- **Call and dictation UI**: `apps/client/src/App.tsx`, `apps/client/src/Chat.tsx`, `apps/client/src/Directo.tsx`, `apps/client/src/look/Wave.tsx`, `apps/client/src/VoiceControls.tsx`, `apps/client/src/avatar/VideoAvatar.tsx`, `apps/client/src/avatar/speechPause.ts`, `apps/client/src/directo.css`

## What it does

Talk to a companion hands-free, or dictate a message, with speech recognised and synthesised only on the owner's Mac.

1. **Listen.** The client opens the microphone with echo cancellation. An energy voice-activity detector with an adaptive noise floor cuts each utterance (120 ms to start, 750 ms of quiet to end, at least 350 ms, at most 30 s). The audio is resampled to 16 kHz mono PCM16 WAV.
2. **Transcribe.** `POST /api/voice/transcribe` sends base64 WAV (up to 6 MiB, about 3 minutes) to `whisper-server` (whisper.cpp, `ggml-large-v3-turbo-q5_0`). Spanish, English and Japanese are detected automatically. Warm transcription takes about 1.2 s.
3. **Reply.** The call sends the text as a normal chat turn with `voice: { character }`. The control plane then adds rules that make the bot answer in three lines: `[EMOTION]` (one of the 33 `AVATAR_EMOTIONS` tags, such as `neutral`, `celebrate`, `furious` or `cry`; an unknown tag becomes `neutral`), `[JP]` (natural spoken Japanese, 1–3 sentences, English words in katakana) and `[ES]` (Spanish subtitles). The turn, its tool activity and approvals appear in the chat as usual. The stream stays raw, but history keeps only the `[ES]` display text (`voiceSubtitle`), without tags or action blocks, so later prompts never see them. A reply without tags keeps its text, minus action blocks. A reply with no text left is stored as `(no output)`. A reply that asks for a private file or page keeps that `actionKind`, so guests see only a placeholder. Each step of a turn that uses tools is parsed as its own reply, so the answer after a tool is also subtitled and spoken. A turn that waits for an approval keeps its voice, and allowing it inside the call speaks the rest of the turn. Hanging up then only silences it: the approved action and its reply continue in the chat, where **Parar** cancels them.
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

1. `fallback_direct_tts.enabled`: `GptSovitsTtsProvider` posts to `/tts` and returns the finished WAV. VOICEVOX and RVC are not used. With an `endpoint`, it calls your own server. Without one, the daemon starts its direct speech worker on first use and stops it on close. `engine` is `gpt-sovits` or `fish-speech-mlx`. For `fish-speech-mlx`, and for any managed worker, a missing `ref_audio_path` file makes the character unavailable.
2. Otherwise `VoicevoxTtsProvider` makes the base speech. If `rvc.enabled`, `RvcVoiceConverter` changes its timbre; if not, the base speech is returned untouched. Both speech providers implement `TTSProvider`, and the converter implements `VoiceConverter`.

The converter talks to a persistent RVC worker: `GET /health`, `POST /load` with `character_id`, `pth_path` and `index_path` (empty if there is none), and `POST /convert` with the WAV as the body and the RVC settings in the query. One queue runs every load and conversion. The model loads again only when the character, its files or the managed worker process change, or after a failure. If the worker answers 409 because it restarted and lost its model, the converter loads the model and repeats that phrase once.

If RVC fails, the phrase fails with a clear error. With `REQUENA_RVC_FALLBACK_TO_BASE=1` the base voice plays instead, and the converter status reports it. The status checks the RVC setup and model files live, so a repair shows at once. A worker failure marks only its own character, until RVC works again or you switch to a character without RVC. A phrase that fails does not change the active character.

| Variable | Use |
| --- | --- |
| `REQUENA_VOICE_CHARACTERS_FILE` | Another path for `characters.json` |
| `REQUENA_RVC_URL` | An RVC worker that is already running; it wins over the command |
| `REQUENA_RVC_COMMAND` | The executable to start on first use, with `--host 127.0.0.1 --port <port>`. No arguments; a relative path starts at `REQUENA_RVC_DIR`. Default: `~/.requena-bots/voice/rvc/run`, if it is an executable file |
| `REQUENA_RVC_DIR` | Working folder of that command |
| `REQUENA_DIRECT_TTS_COMMAND` | The same for direct speech without an `endpoint`. Default: `~/.requena-bots/voice/fish/run`, if it is an executable file |
| `REQUENA_DIRECT_TTS_DIR` | Working folder of that command |
| `REQUENA_RVC_FALLBACK_TO_BASE` | `1` plays the base voice when RVC fails |

RVC and direct speech addresses must be `http://` on loopback, without a user, password, query or fragment, and redirects are refused, so audio cannot leave the Mac.

`GET /api/voice/characters` lists each character with its readiness. `POST /api/voice/character` with `{ "character": "<id>" }` loads its model ahead of time; one caller may run one switch at a time. When a call starts, the client loads its voice without delaying the microphone; only a call with Mio reads the list first. Ending or restarting a call cancels a load or a turn that has not been sent yet.

## Python workers

Both workers bind to loopback only, unless you start them by hand with `--allow-remote`. Each one runs its model on a single thread, so requests queue, and answers 24 kHz mono PCM16 WAV. RVC refuses a body over 32 MiB with 413. Fish answers 400 for blank text, a reference clip it cannot read, or a result with no valid audio.

**RVC** (`scripts/rvc-worker/server.py`) runs RVC v1 and v2 models with PyTorch on MPS, or on the CPU without it. It needs no `fairseq`: ContentVec comes from `transformers`. The pitch method is `rmvpe` or `fcpe`; `pm`, `harvest` and `crepe` use `fcpe` with a warning. Checkpoints load with `weights_only`, so a downloaded `.pth` cannot run code. Run `scripts/rvc-worker/setup.sh` from the checkout you keep, because it links `~/.requena-bots/voice/rvc/run` to that checkout, unless you put your own launcher file there. It also creates `rvc-venv` and downloads ContentVec, RMVPE and the Azusa model.

**Fish Audio S2 Pro** (`scripts/fish-worker/server.py`) speaks through `mlx-audio` in the voice of `ref_audio_path`, and encodes each clip once. To install it, create `~/.requena-bots/voice/fish-venv` with Python 3.12 and `scripts/fish-worker/requirements.txt`, then link `~/.requena-bots/voice/fish/run` to `scripts/fish-worker/run`. Start it once by hand to download the model (about 6.3 GB), because the daemon waits only 60 s for a worker to start. Then set the character:

```json
"fallback_direct_tts": {
  "enabled": true,
  "engine": "fish-speech-mlx",
  "ref_audio_path": "./models/fish/azusa/azusa_ref_short.wav",
  "prompt_text": "<exact transcript of the clip>"
}
```

On an M4 Pro, RVC converts a 4 s phrase in about 0.3 s. Fish takes about 1.3 to 1.7 times the length of the speech, so long replies pause between sentences, and a sentence of more than about 18 s can reach the 30 s limit. The first Fish phrase also waits about 20 s for the model, because choosing a character does not start the direct speech worker.

A managed worker gets only the provider environment allowlist. `REQUENA_RVC_PYTHON`, `REQUENA_RVC_HUBERT_DIR`, `REQUENA_FISH_PYTHON` and `REQUENA_FISH_MODEL` therefore work only when you start the worker by hand, or when your own launcher script sets them.

## In chat

The call is one screen named **Directo**: the character above, the subtitle, one card and the line of the call below.

- Tap the phone in the header to check the Mac's voice engines and request microphone access. The character stands in its room, shows the reply's emotion and offers with `Ofrecer.mp4` while this bot waits for an approval. Drag the handle under it for more picture or more content.
- The subtitle lights each word as it is heard. **JP** shows or hides the Japanese line, and this device remembers it.
- **Silenciar** pauses listening. **Escribir** mutes the microphone until you close the keyboard, then restores the previous setting. **Cortar**, or a tap on the character, stops the current reply. **Colgar** ends the call. Escape or the corner button shrinks the call to a pill, and the call goes on while you use the app.
- **One card.** The newest result shows below the subtitle. A new approval takes its place until you decide. You can pick another card meanwhile and return with **Ver el permiso**, and [holding the button](interface.md#controls) allows it. Before the first result, the card shows what waits for you today. The [drawings](interface.md#results) are those of the chat. Completed Composio searches and schema lookups never become cards.
- **The line of the call.** `Wave` draws each stretch by speaker, with an icon where each card arrived. Drag it back, or tap it, to hear a stretch again with its subtitle and card. **Volver al directo** returns. The microphone does not listen during a replay. The audio of the last 10 minutes stays in memory only and is erased when the call ends.
- **Chips.** While it listens, the call offers first questions, the options of a pending choice, or **Repítelo**, **Más corto** and **¿Y qué más?**. After an interruption, **Sigue** speaks what was left without asking the bot again.
- **Guests.** A consulted bot appears next to the host while it works and answers. The voice stays the host’s.
- **Lost connection.** The call waits for the Mac and goes on by itself. It never repeats a message that may have arrived.
- **After hanging up**, the screen lists the panels, files and changes of the call, and the approvals that still wait. **Volver al chat** or **Llamar otra vez** closes it.
- **Background.** The color follows the bot who speaks. `data-phase` and `data-emotion` on the call surface drive the glow. Reduced motion keeps the colors without movement.
- Tap the composer microphone to dictate, then tap **Parar** to insert the transcript at the cursor or replace the selection. Review the draft before sending. **Cancelar** discards the recording. Dictation only requires Whisper.

## Engines

The daemon starts each engine on first use, on a free loopback port, in its own process group, with the provider environment allowlist. A crashed engine restarts on the next request, and closing the daemon stops them. `GET /api/voice/status` reports whether each one is installed and running, plus the RVC converter and the active character. Defaults, overridable with `REQUENA_WHISPER_SERVER`, `REQUENA_WHISPER_MODEL` and `REQUENA_VOICEVOX_DIR`:

- `whisper-server` from Homebrew `whisper-cpp`, with the model in `~/.requena-bots/voice/whisper/`.
- The native VOICEVOX engine 0.26.2 for Apple Silicon in `~/.requena-bots/voice/voicevox/macos-arm64/`. No Docker is needed. Credit the voices as "VOICEVOX:<character>" wherever they are published.

The voice routes follow the chat routes: any authenticated caller, including a paired iPhone, may use all five with its own device token. Engines and models run only on the Mac. A paired iPhone exchanges the call audio with the daemon.

On iOS, audio output starts suspended. `call.start()` runs `player.unlock()` before it asks for the microphone, which resumes the `AudioContext` (or `webkitAudioContext`) and plays one silent sample. It does the same for the `interrupted` state of iOS, and a failure there does not stop the call. If the microphone cannot open, the call closes the audio output. `apps/client/src/Directo.tsx` starts the call after it checks the engines, so this runs shortly after the tap, not inside it. Playback also tries to resume before each sentence. The app asks for the microphone through `NSMicrophoneUsageDescription` on macOS and iOS.

Limits:
- The daemon admits at most 2 transcriptions and 4 syntheses at once. One caller (a bearer token) gets 1 and 2 of them. It checks this before reading the body and answers 429 rather than queueing.
- Engine requests time out after 30 s.
- WAV uploads must be whole, untruncated PCM frames.
- A call cuts an utterance at 30 s, pauses included. Dictation keeps at most 170 s.

The client synthesises one sentence at a time, the next while the current one plays. Interrupt silences the reply and ignores the rest of its stream, but lets the daemon finish that turn. The next utterance waits for it instead of hitting a busy session. Ending the call aborts the stream, except for a turn that resumed after an approval. An engine that dies, even by a signal, restarts on the next request. Closing the daemon waits for its engines to exit, escalating from SIGTERM to SIGKILL. An action block in a voice reply is never spoken or subtitled.

## Verification

`apps/client/src/Directo.test.tsx` checks the companion's emotion, speech-pause and approval signals, subtitles, cards, approvals, guests, replay, the pill, hanging up, microphone states, setup hints and draft insertion. On iPhone, check both themes, the keyboard and safe areas. On desktop, tab through the call and press Escape to return focus to chat.

Run `pnpm check`. `packages/shared/src/voice.test.ts` streams replies in several chunk sizes. `packages/providers/src/voice.test.ts` starts stand-in engines, transcribes and synthesises, and checks that they stop. It also covers `characters.json`, prompts, RVC and direct speech with fake servers. `scripts/rvc-setup.test.ts` runs the RVC installer in a temporary home. `pnpm check` does not run the Python worker tests, because they need the installed environments: in `scripts/rvc-worker` run `~/.requena-bots/voice/rvc-venv/bin/python -m unittest test_server`, and in `scripts/fish-worker` the same with `fish-venv`. They use stand-in models, so also start a worker by hand and send it a WAV or a sentence. `apps/daemon/src/voice-routes.test.ts` covers authentication, a paired phone on every route, size limits and error mapping. `apps/client/src/voice/voice.test.ts` drives a whole call with fakes, including mute, empty transcripts and interruption. For a live check, start a daemon with a scratch database, call `/api/voice/speak` for each companion, convert the WAV to 16 kHz and transcribe it back. Microphone capture inside the Tauri app and on iPhone must be checked by hand.

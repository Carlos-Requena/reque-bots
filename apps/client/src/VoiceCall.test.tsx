import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_MESSAGE_CHARS } from "@requena-bots/shared";
import type * as Avatar from "./avatar/VideoAvatar.js";
import { VideoAvatar } from "./avatar/VideoAvatar.js";
import { Chat } from "./Chat.js";
import { VoiceCall } from "./VoiceCall.js";
import { insertTranscript, voiceHint } from "./VoiceControls.js";
import { localDaemon } from "./daemonClient.js";
import { previewGroup } from "./conversation.js";
import { useWorkspace } from "./useWorkspace.js";
import type { CallState } from "./voice/call.js";
import type * as VoiceHook from "./voice/useVoice.js";
import { useDictation, useVoiceCall, voiceForVideoCharacter } from "./voice/useVoice.js";

vi.mock("./avatar/VideoAvatar.js", async (importOriginal) => {
  const actual = await importOriginal<typeof Avatar>();
  return { ...actual, VideoAvatar: vi.fn(actual.VideoAvatar) };
});

vi.mock("./voice/useVoice.js", async (importOriginal) => ({
  ...await importOriginal<typeof VoiceHook>(),
  useVoiceCall: vi.fn(),
  useDictation: vi.fn()
}));

const speaking: CallState = {
  phase: "speaking", muted: false, level: 0.1, emotion: "neutral", error: "",
  lines: [
    { id: 1, role: "user", text: "Earlier prompt", spoken: "", done: true },
    { id: 2, role: "bot", text: "Earlier answer", spoken: "", done: true },
    { id: 3, role: "user", text: "¿Listo?", spoken: "", done: true },
    { id: 4, role: "bot", text: "¡Sí!", spoken: "はい！", done: false }
  ]
};

function Surface({ chat, group }: { chat: boolean; group: boolean }) {
  const preview = useWorkspace(localDaemon, false);
  const current = group ? previewGroup() : preview.current;
  const workspace = {
    ...preview, current, session: current?.session, pending: group ? [] : preview.pending,
    connecting: false, busy: false
  };
  if (chat) return <Chat workspace={workspace} mobile studio={false} open={vi.fn()} back={vi.fn()} domain="localhost" />;
  return <VoiceCall workspace={workspace} paused={false} close={vi.fn()} />;
}

function render(state = speaking, group = false, chat = false, isSpeechPaused = false) {
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => key.startsWith("requena.model.") ? "mihari" : null
  });
  vi.mocked(useVoiceCall).mockReturnValue({
    state, analyser: null, isSpeechPaused, mood: "idle", active: state.phase !== "failed",
    start: vi.fn(), end: vi.fn(), interrupt: vi.fn(), mute: vi.fn(), type: vi.fn()
  });
  return renderToStaticMarkup(<Surface chat={chat} group={group} />);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("voice call UI", () => {
  it("uses the saved character, announces only the current subtitles and prioritizes approval requests", () => {
    const html = render();
    expect(html).toContain('aria-label="Call with Research Bot"');
    expect(html).toContain('aria-label="Mihari"');
    expect(html).toContain('data-variant="call"');
    expect(html).toContain('data-mode="talking"');
    expect(html.match(/<video /g)).toHaveLength(2);
    expect(useVoiceCall).toHaveBeenCalledWith(expect.anything(), "mihari");
    expect(html).toContain("Speaking");
    expect(html).toContain("¿Listo?");
    expect(html).toMatch(/lang="es"[^>]+aria-live="polite"[^>]*>¡Sí!/);
    expect(html).toContain('lang="ja">はい！');
    expect(html).not.toContain("Earlier");
    expect(html).toContain("Needs your OK · files.write");
    expect(html).toContain('aria-label="Interrupt"');
    expect(html).toContain('aria-label="End call"');
  });
  it("uses Mihari’s voice only for Mihari", () => {
    expect(voiceForVideoCharacter("mihari")).toBe("mihari");
    for (const id of ["azusa", "azusa-sleepy", "mio"] as const)
      expect(voiceForVideoCharacter(id)).toBe("azusa");
  });
  it("passes the 33-tag emotion, speech pauses and pending approvals to the companion", () => {
    const html = render({ ...speaking, emotion: "furious" }, false, false, true);
    expect(html).toContain('data-overlay="anger-vein"');
    expect(vi.mocked(VideoAvatar).mock.lastCall?.[0]).toMatchObject({
      emotion: "furious", isSpeaking: true, isThinking: false, isSpeechPaused: true, isAwaitingConfirmation: true
    });
  });
  it("lets speech win over a pending approval and offers it as soon as the reply ends", () => {
    expect(render()).toContain('data-mode="talking"');
    const listening = { ...speaking, phase: "listening" as const };
    expect(render(listening)).toContain('data-mode="offering"');
    expect(vi.mocked(VideoAvatar).mock.lastCall?.[0]).toMatchObject({ isAwaitingConfirmation: true, isSpeaking: false });
    expect(render(listening, true)).toContain('data-mode="idle"');
    expect(vi.mocked(VideoAvatar).mock.lastCall?.[0]).toMatchObject({ isAwaitingConfirmation: false });
  });
  it.each(["thinking", "transcribing"] as const)("shows thinking while %s", (phase) => {
    expect(render({ ...speaking, phase })).toContain('data-mode="thinking"');
  });
  it("shows a live meter only when listening to an unmuted microphone and scopes activity to the chat", () => {
    const state = { ...speaking, phase: "listening" as const };
    const html = render(state, true);
    expect(html).toContain("Listening");
    expect(html).toContain("voice-meter");
    expect(html).toContain("handed this conversation to you");
    expect(html).not.toContain("files.write");
    expect(html).toMatch(/disabled="" aria-label="Interrupt"/);
    const muted = render({ ...state, muted: true });
    expect(muted).toContain("Muted");
    expect(muted).not.toContain("voice-meter");
  });
  it("offers a way out after microphone failure", () => {
    const html = render({ ...speaking, phase: "failed", error: "Permission denied" });
    expect(html).toContain('role="alert"');
    expect(html).toContain("Permission denied");
    expect(html).toContain("Back to chat");
    expect(html).not.toContain("Mute microphone");
  });
  it("requires only transcription for dictation and explains offline and missing engines", async () => {
    const ready = { ready: true, detail: "Installed" };
    const missing = { ready: false, detail: "Missing" };
    const api = { voiceStatus: async () => ({ transcription: ready, speech: missing }) };
    expect(await voiceHint(null, true)).toContain("Connect to your Mac");
    expect(await voiceHint(api, false)).toBe("");
    expect(await voiceHint(api, true)).toContain("VOICEVOX");
    expect(await voiceHint({ voiceStatus: async () => ({ transcription: missing, speech: ready }) }, false))
      .toContain("Whisper");
    expect(await voiceHint({ voiceStatus: vi.fn().mockRejectedValue(new Error()) }, true)).toContain("connection");
  });
});

describe("composer dictation", () => {
  it.each([
    [false, false, "Dictate message"],
    [true, false, "Stop dictation"],
    [false, true, "Transcribing…"]
  ] as const)("renders recording=%s and transcribing=%s without requesting audio", (recording, transcribing, label) => {
    const start = vi.fn();
    vi.mocked(useDictation).mockReturnValue({
      recording, transcribing, level: 0.2, error: "", start, stop: vi.fn(), cancel: vi.fn()
    });
    const html = render(speaking, false, true);
    expect(html).toContain('aria-label="Call"');
    expect(html).toContain('type="button" class="icon dictate" aria-label="' + label + '"');
    expect(html.includes("voice-meter")).toBe(recording);
    expect(start).not.toHaveBeenCalled();
  });
  it("preserves surrounding draft text and punctuation and rejects overflow", () => {
    expect(insertTranscript("Hola mundo", "al", 5, 5)).toEqual({ value: "Hola al mundo", caret: 8 });
    expect(insertTranscript("Hola Juan!", "Ana", 5, 9)).toEqual({ value: "Hola Ana!", caret: 8 });
    expect(insertTranscript("Hola", "Ana", 4, 4)).toEqual({ value: "Hola Ana", caret: 8 });
    expect(insertTranscript("x".repeat(MAX_MESSAGE_CHARS), "x", 0, 0)).toBeNull();
  });
});

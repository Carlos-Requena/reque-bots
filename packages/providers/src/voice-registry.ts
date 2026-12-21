import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  DEFAULT_VOICE_CHARACTERS_FILE,
  VoiceCharactersFileSchema,
  type VoiceCharacterConfig,
  type VoiceCharacterId,
  type VoiceCharactersFile
} from "@requena-bots/shared";
import { VoiceError } from "./voice-engine.js";

/** A character with its configured files as absolute paths, or `null` where none is set. */
export interface ResolvedVoiceCharacter {
  readonly id: VoiceCharacterId;
  readonly config: VoiceCharacterConfig;
  readonly pthPath: string | null;
  readonly indexPath: string | null;
  readonly refAudioPath: string | null;
  readonly systemPromptPath: string | null;
}

export interface VoicePrompt {
  readonly displayName: string;
  readonly personaPrompt?: string;
}

function readIfPresent<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

function isInside(base: string, target: string): boolean {
  const path = relative(base, target);
  return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

function realTarget(path: string): string {
  const real = readIfPresent(() => realpathSync(path));
  if (real !== undefined) return real;
  if (readIfPresent(() => lstatSync(path)) !== undefined) throw new Error("it is a broken link");
  const parent = dirname(path);
  return parent === path ? path : join(realTarget(parent), basename(path));
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : "unknown error";
}

/**
 * The only reader of `characters.json` and its `prompts/<id>.txt` files. An edit applies on the next
 * call. Without a file it serves the built-in characters, but a broken file is always an error.
 * Every configured path must stay inside the folder that holds `characters.json`.
 */
export class VoiceCharacterRegistry {
  private readonly file: string | undefined;
  private cached: { readonly mtimeMs: number; readonly size: number; readonly data: VoiceCharactersFile } | undefined;

  constructor(charactersFile: string | undefined) {
    this.file = charactersFile === undefined ? undefined : resolve(charactersFile);
  }

  load(): VoiceCharactersFile {
    const { file } = this;
    if (file === undefined) return DEFAULT_VOICE_CHARACTERS_FILE;
    try {
      const stat = readIfPresent(() => statSync(file));
      if (stat === undefined) {
        realTarget(file);
        return DEFAULT_VOICE_CHARACTERS_FILE;
      }
      if (this.cached?.mtimeMs === stat.mtimeMs && this.cached.size === stat.size) return this.cached.data;
      const parsed = VoiceCharactersFileSchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
      if (!parsed.success) {
        const issues = parsed.error.issues.slice(0, 3);
        throw new Error(issues.map((issue) => `${issue.path.join(".") || "file"}: ${issue.message}`).join("; "));
      }
      for (const [id, config] of Object.entries(parsed.data.characters)) this.resolve(id, config);
      this.cached = { mtimeMs: stat.mtimeMs, size: stat.size, data: parsed.data };
      return parsed.data;
    } catch (error) {
      if (error instanceof VoiceError) throw error;
      throw new VoiceError("engine", `Could not read ${file}: ${describe(error)}`);
    }
  }

  activeCharacterId(): VoiceCharacterId {
    return this.load().active_character;
  }

  list(): readonly ResolvedVoiceCharacter[] {
    return Object.entries(this.load().characters).map(([id, config]) => this.resolve(id, config));
  }

  get(id: VoiceCharacterId): ResolvedVoiceCharacter | undefined {
    const { characters } = this.load();
    const config = Object.hasOwn(characters, id) ? characters[id] : undefined;
    return config && this.resolve(id, config);
  }

  loadPrompt(id: VoiceCharacterId): VoicePrompt | undefined {
    const character = this.get(id);
    if (character === undefined) return undefined;
    const { config, systemPromptPath } = character;
    let written: string | undefined;
    try {
      written = systemPromptPath === null ? undefined : readIfPresent(() => readFileSync(systemPromptPath, "utf8"));
    } catch (error) {
      throw new VoiceError("engine", `Could not read the prompt of ${id}: ${describe(error)}`);
    }
    const personaPrompt = written?.trim() || config.persona;
    return { displayName: config.display_name, ...(personaPrompt ? { personaPrompt } : {}) };
  }

  private resolve(id: VoiceCharacterId, config: VoiceCharacterConfig): ResolvedVoiceCharacter {
    return {
      id,
      config,
      pthPath: this.contain(id, "pth_path", config.rvc.pth_path),
      indexPath: this.contain(id, "index_path", config.rvc.index_path),
      refAudioPath: this.contain(id, "ref_audio_path", config.fallback_direct_tts?.ref_audio_path),
      systemPromptPath: this.contain(id, "system_prompt_file", config.system_prompt_file)
    };
  }

  private contain(id: VoiceCharacterId, field: string, path: string | undefined): string | null {
    if (this.file === undefined || !path?.trim()) return null;
    const baseDir = dirname(this.file);
    const target = resolve(baseDir, path);
    let inside: boolean;
    try {
      inside = isInside(baseDir, target) && isInside(realTarget(baseDir), realTarget(target));
    } catch (error) {
      throw new VoiceError("engine", `Could not resolve ${field} of ${id}: ${describe(error)}`);
    }
    if (!inside) throw new VoiceError("engine", `The ${field} of ${id} must stay inside ${baseDir}.`);
    return target;
  }
}

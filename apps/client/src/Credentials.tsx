import { useState } from "react";
import {
  MAX_VAULT_SECRET_CHARS,
  MIN_VAULT_SECRET_CHARS,
  type VaultSecretMetadata
} from "@requena-bots/shared";

export function takePassword(input: Pick<HTMLInputElement, "value">) {
  const value = input.value;
  input.value = "";
  return value;
}

export function PasswordField() {
  return (
    <label>
      New secret value
      <input
        type="password"
        autoComplete="new-password"
        spellCheck={false}
        autoCapitalize="none"
        required
        minLength={MIN_VAULT_SECRET_CHARS}
        maxLength={MAX_VAULT_SECRET_CHARS}
        pattern="[\x21-\x7e][\x20-\x7e]*[\x21-\x7e]"
        title="Use printable ASCII without leading or trailing spaces."
      />
    </label>
  );
}

export function httpsHost(raw: string) {
  try {
    const url = new URL(raw);
    const host = url.hostname;
    if (
      url.protocol === "https:" &&
      !url.port &&
      raw.split("/")[2] === host &&
      /^[\x21-\x7e]+$/.test(raw) &&
      !/[?#\\]/.test(raw) &&
      url.href.replace(/\/+$/, "") === raw.replace(/\/+$/, "") &&
      host.length <= 253 &&
      /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/.test(host) &&
      !/\.(local|localhost|internal|arpa)$/.test(host)
    )
      return host;
  } catch {
    return "";
  }
  return "";
}

export function credentialPrefix(header: string) {
  return header === "authorization" ? "Bearer " : "";
}

export function Credential({
  host,
  secrets,
  current,
  header
}: {
  host: string;
  secrets: VaultSecretMetadata[];
  current?: string | undefined;
  header: string;
}) {
  const available = secrets.filter(
    (s) =>
      s.allowedHosts.includes(host) &&
      s.injectionHeader === header &&
      s.injectionPrefix === credentialPrefix(header)
  );
  const [id, choose] = useState(current ?? "");
  const selected = available.some((s) => s.id === id) ? id : "";
  if (!host)
    return (
      <small>Use an HTTPS URL with a lowercase public host, no port, credentials, query or fragment.</small>
    );
  return (
    <>
      {available.length > 0 && (
        <label>
          Credential
          <select name="secret" value={selected} onChange={(e) => choose(e.target.value)}>
            <option value="">New API key</option>
            {available.map((s) => (
              <option value={s.id} key={s.id}>
                {s.name} · {s.injectionHeader}
              </option>
            ))}
          </select>
        </label>
      )}
      {!selected && <PasswordField />}
      <small>
        {selected ? "Using a Vault credential" : "Stored in Vault"} · {header} · {host}
      </small>
    </>
  );
}

export function readCredential(form: HTMLFormElement) {
  const password = form.querySelector('input[type="password"]');
  if (password instanceof HTMLInputElement) return { apiKey: takePassword(password) };
  const secret = form.querySelector('select[name="secret"]');
  if (secret instanceof HTMLSelectElement && secret.value) return { vaultSecretId: secret.value };
  throw new Error("Choose a credential for this host.");
}

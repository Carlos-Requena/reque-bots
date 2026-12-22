const STARTERS: Readonly<Record<string, readonly string[]>> = {
  azusa: ["¿Qué tengo hoy?", "¿Qué hay de correo?", "Avísame antes de mi próxima reunión"],
  mio: ["Resúmeme lo de esta semana", "Ayúdame con un texto", "¿Qué queda pendiente?"],
  mihari: ["¿Qué tiempo hace?", "Vigila una web por mí", "¿Cómo va la copia de seguridad?"]
};

/** First things to ask a bot, for an empty chat and for the start of a call. */
export function startersFor(botId: string): readonly string[] {
  return (Object.hasOwn(STARTERS, botId) ? STARTERS[botId] : undefined) ?? ["¿Qué puedes hacer por mí?", "¿Qué tengo hoy?"];
}

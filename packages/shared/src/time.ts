import { z } from "zod";

/** Accepts any ISO-8601 instant and normalizes it to UTC so stored values sort chronologically. */
export const IsoTimestampSchema = z
  .string()
  .datetime({ offset: true })
  .transform((value) => new Date(value).toISOString());

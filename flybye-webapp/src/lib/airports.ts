import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";

export type Airport = Database["public"]["Functions"]["search_airports"]["Returns"][number];

/** What an airport box holds: the typed text, and the airport once it's known. */
export interface AirportField {
  text: string;
  airport: Airport | null;
}

export const NO_AIRPORT: AirportField = { text: "", airport: null };

/** Up to 8 airports by code, city or name. Throws when they can't be loaded. */
export async function searchAirports(text: string): Promise<Airport[]> {
  const { data, error } = await supabase.rpc("search_airports", { q: text });
  if (error) throw error;
  return data ?? [];
}

/** The airports with these codes, by code. Throws when they can't be loaded. */
export async function getAirports(codes: string[]): Promise<Record<string, Airport>> {
  const { data, error } = await supabase
    .from("airports")
    .select("iata_code, name, city, country, timezone")
    .in("iata_code", codes);
  if (error) throw error;
  return Object.fromEntries((data ?? []).map((a) => [a.iata_code, a]));
}

/** The chosen airport, or the one whose code was typed without picking it. */
export async function resolveAirport({ text, airport }: AirportField): Promise<Airport | null> {
  if (airport) return airport;
  const code = text.trim().toUpperCase();
  if (!code) return null;
  return (await getAirports([code]))[code] ?? null;
}

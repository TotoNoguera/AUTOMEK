// Kilometraje en formato argentino: el punto separa miles, nunca decimales.
// Los campos de kilometraje son de texto: en un input numérico "102.600" es el decimal 102,6 y se perdían cifras.

export const MAX_KM = 999_999;

export const KM_ERROR = "Kilometraje inválido: ingresá un número entero de hasta 6 cifras (ej.: 102.600)";

/** Sin separador ("102600") o con un punto de miles bien ubicado ("102.600"). */
const KM_PATTERN = /^(\d{1,6}|[1-9]\d{0,2}\.\d{3})$/;

/** Texto → entero. Devuelve `undefined` si está vacío y `null` si no es un kilometraje válido. */
export function parseKm(text: string): number | null | undefined {
  const value = text.trim();
  if (value === "") return undefined;
  return KM_PATTERN.test(value) ? Number(value.replace(".", "")) : null;
}

/** Entero → "102.600". No usa toLocaleString: se ve igual en cualquier dispositivo. */
export function formatKm(value: number | null | undefined, empty = "-"): string {
  return value == null ? empty : String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

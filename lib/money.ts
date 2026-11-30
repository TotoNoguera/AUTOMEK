/** Redondea a centavos para evitar residuos de coma flotante (9000.970000000001). */
export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** Saldo pendiente de una orden a partir de su total y los pagos efectivamente cobrados. */
export function pendingAmount(total: number, payments: Array<{ monto: number; status: string }>): number {
  const paid = payments.filter((p) => p.status === "PAGADO").reduce((sum, p) => sum + p.monto, 0);
  return round2(total - paid);
}

export const MONEY_ERROR = "Importe inválido: usá punto para los miles y coma para los centavos (ej.: 110.000 o 1500,50)";

/** Sin separador ("110000") o con puntos de miles bien ubicados ("110.000"); coma opcional con 1 o 2 centavos. */
const MONEY_PATTERN = /^(\d+|[1-9]\d{0,2}(\.\d{3})+)(,\d{1,2})?$/;

/**
 * Texto en formato argentino → número. Devuelve `undefined` si está vacío y `null` si es inválido o ambiguo
 * ("1500.50", "110.00", "110,000"): ante la duda no se guarda nada. No admite negativos.
 */
export function parseMoney(text: string): number | null | undefined {
  const value = text.trim().replace(/^\$\s*/, "");
  if (value === "") return undefined;
  if (!MONEY_PATTERN.test(value)) return null;
  const parsed = Number(value.replace(/\./g, "").replace(",", "."));
  return Number.isFinite(parsed) ? parsed : null;
}

/** Para cálculos en pantalla mientras se escribe: lo inválido o vacío cuenta como 0 (el formulario no deja enviarlo). */
export const moneyValue = (text: string): number => parseMoney(text) ?? 0;

/** Número → texto de un campo de importe: 110000 → "110.000", 1500.5 → "1.500,50". Vuelve a leerse igual. */
export function formatMoneyInput(value: number | null | undefined, empty = ""): string {
  if (value == null || !Number.isFinite(value)) return empty;
  const [integer, cents] = Math.abs(round2(value)).toFixed(2).split(".");
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${value < 0 ? "-" : ""}${grouped}${cents === "00" ? "" : `,${cents}`}`;
}

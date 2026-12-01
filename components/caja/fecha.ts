import { APP_TIMEZONE } from "@/lib/dates";

/** "01/12/2026 09:45" en hora argentina, para las tablas. */
export const fechaTabla = (value: string) =>
  new Date(value)
    .toLocaleString("es-AR", { timeZone: APP_TIMEZONE, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .replace(",", "");

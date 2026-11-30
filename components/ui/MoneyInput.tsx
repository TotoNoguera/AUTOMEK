"use client";

import { InputHTMLAttributes, useEffect, useRef } from "react";
import { Input } from "@/components/ui/Input";
import { MONEY_ERROR, formatMoneyInput, parseMoney } from "@/lib/money";
import { cn } from "@/lib/utils";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type" | "min" | "max" | "step"> & {
  value: string;
  onValueChange: (value: string) => void;
  /** true si el importe tiene que ser mayor a 0 */
  positive?: boolean;
  /** Clases del contenedor (columnas de una grilla, por ejemplo) */
  containerClassName?: string;
};

/**
 * Campo de importe en formato argentino (punto para miles, coma para centavos).
 * Mientras se escribe NO se toca el texto (el cursor no salta): debajo se muestra lo que se va a guardar. Al salir del
 * campo se agregan los separadores. Un texto inválido o ambiguo impide enviar el formulario.
 */
export function MoneyInput({ value, onValueChange, positive = false, containerClassName, className, onBlur, ...props }: Props) {
  const ref = useRef<HTMLInputElement>(null);
  const parsed = parseMoney(value);
  const error = parsed === null ? MONEY_ERROR : positive && parsed === 0 ? "El importe debe ser mayor a 0" : "";

  // El navegador no deja enviar el formulario y muestra este mensaje sobre el campo
  useEffect(() => ref.current?.setCustomValidity(error), [error]);

  return (
    <div className={cn("min-w-0", containerClassName)}>
      <Input
        {...props}
        ref={ref}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        className={cn(error && "border-red-500/70", className)}
        value={value}
        onChange={(e) => onValueChange(e.target.value)}
        onBlur={(e) => {
          if (typeof parsed === "number") onValueChange(formatMoneyInput(parsed));
          onBlur?.(e);
        }}
      />
      {parsed === null ? (
        <p className="mt-1 text-xs text-red-400" aria-live="polite">Usá punto para miles y coma para centavos</p>
      ) : parsed ? (
        <p className="mt-1 text-xs text-emerald-400" aria-live="polite">$ {formatMoneyInput(parsed)}</p>
      ) : null}
    </div>
  );
}

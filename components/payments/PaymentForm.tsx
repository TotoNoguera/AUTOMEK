"use client";

import { useEffect, useState } from "react";
import { useSubmitGuard } from "@/lib/useSubmitGuard";
import { Button } from "@/components/ui/Button";
import { MoneyInput } from "@/components/ui/MoneyInput";
import { moneyValue } from "@/lib/money";
import { Input, Label, Select } from "@/components/ui/Input";

interface PaymentMethod {
  id: string;
  tipo: string;
  nombre: string;
}

export interface PaymentFormValues {
  methodId: string;
  monto: number;
  nota?: string;
}

/** Formulario de importe + método de pago, compartido por la seña del turno y el cobro de la orden. */
export function PaymentForm({
  onSubmit,
  submitLabel,
  initialAmount = "",
  excludeCuentaCorriente = false,
  withNote = false,
}: {
  /** Devuelve true si se registró */
  onSubmit: (values: PaymentFormValues) => Promise<boolean>;
  submitLabel: string;
  initialAmount?: string;
  excludeCuentaCorriente?: boolean;
  withNote?: boolean;
}) {
  const { submitting, guard } = useSubmitGuard();
  const [methods, setMethods] = useState<PaymentMethod[]>([]);
  const [methodId, setMethodId] = useState("");
  const [monto, setMonto] = useState(initialAmount);
  const [nota, setNota] = useState("");

  useEffect(() => setMonto(initialAmount), [initialAmount]);

  useEffect(() => {
    fetch("/api/payment-methods")
      .then((response) => (response.ok ? response.json() : []))
      .then(setMethods)
      .catch((error) => console.error("Error loading payment methods:", error));
  }, []);

  async function handle(e: React.FormEvent) {
    e.preventDefault();
    const ok = await onSubmit({ methodId, monto: moneyValue(monto), nota: nota || undefined });
    if (ok) {
      setMonto("");
      setNota("");
    }
  }

  return (
    <form onSubmit={guard(handle)} className="grid grid-cols-1 gap-3 sm:grid-cols-2 items-start">
      <div>
        <Label htmlFor="pago-monto">Importe</Label>
        <MoneyInput positive id="pago-monto" placeholder="Importe *" value={monto} onValueChange={setMonto} required />
      </div>
      <div>
        <Label htmlFor="pago-metodo">Medio de pago</Label>
        <Select id="pago-metodo" value={methodId} onChange={(e) => setMethodId(e.target.value)} required>
          <option value="">Medio de pago *</option>
          {methods
            .filter((m) => !excludeCuentaCorriente || m.tipo !== "CUENTA_CORRIENTE")
            .map((m) => (
              <option key={m.id} value={m.id}>
                {m.nombre}
              </option>
            ))}
        </Select>
      </div>
      {withNote && (
        <Input type="text" placeholder="Nota (opcional)" maxLength={150} value={nota} onChange={(e) => setNota(e.target.value)} className="sm:col-span-2" />
      )}
      <div className="sm:col-span-2">
        <Button type="submit" loading={submitting} variant="success">
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

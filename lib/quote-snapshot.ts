/** Contenido de un presupuesto que el cliente aprueba: sirve para saber si cambió y para auditarlo. */
export function quoteSnapshot(quote: {
  clientId: string;
  vehicleId: string;
  observaciones: string | null;
  total: number;
  items: Array<{ productId?: string | null; descripcion: string; cantidad: unknown; precioUnitario: number }>;
}) {
  const items = quote.items
    .map((i) => ({ productId: i.productId ?? null, descripcion: i.descripcion, cantidad: Number(i.cantidad), precioUnitario: i.precioUnitario }))
    .sort((a, b) => `${a.descripcion}|${a.precioUnitario}|${a.cantidad}`.localeCompare(`${b.descripcion}|${b.precioUnitario}|${b.cantidad}`));
  return { clientId: quote.clientId, vehicleId: quote.vehicleId, observaciones: quote.observaciones ?? null, total: quote.total, items };
}

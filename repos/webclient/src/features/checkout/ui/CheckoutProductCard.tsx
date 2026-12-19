import { formatCents } from "@/shared/lib/format";

type Props = {
  name: string;
  /** Categoria e dose, quando o catálogo da loja está carregado. */
  detail?: string | null;
  quantity: number;
  /** Preço congelado na ficha (ADR-016). */
  unitPriceInCents: number;
};

export function CheckoutProductCard({
  name,
  detail,
  quantity,
  unitPriceInCents,
}: Props) {
  return (
    <div className="flex flex-row rounded-lg bg-white p-3 shadow-sm">
      <div className="flex w-full flex-col justify-between">
        <div className="flex flex-col">
          <h4 className="!m-0 text-lg !font-bold !text-gray-700">
            {name}
          </h4>
          {detail ? (
            <span className="text-sm text-gray-500">{detail}</span>
          ) : null}
        </div>
        <div className="mt-2 flex flex-row items-center justify-between">
          <span className="text-xl text-gray-800">{quantity} un.</span>
          <span className="text-2xl font-bold text-success">
            {formatCents(unitPriceInCents * quantity)}
          </span>
        </div>
      </div>
    </div>
  );
}

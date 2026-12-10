/** Mesas e comandas no caixa: as mesmas contas do servidor (taxa de serviço, divisão e o que falta pagar). */
export { emAberto, partes, servicoDe } from "../../worker/lib/comandas";
export interface ServicoLoja { bp: number; productId: string }
export const pctServico = (bp: number) => (bp / 100).toLocaleString("pt-BR", { maximumFractionDigits: 2 });

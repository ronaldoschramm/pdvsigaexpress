/**
 * Fila local de vendas: a venda é gravada no aparelho (IndexedDB) ANTES de ir ao servidor,
 * então nada se perde se a internet cair. O servidor é idempotente pelo id da venda,
 * então reenviar a mesma venda nunca duplica.
 */
import { api } from "./api";
import { filaAdicionar, filaListar, filaRemover, idbDisponivel } from "./idb";

export interface VendaLocal {
	id: string;
	tipo: "GERENCIAL" | "FISCAL";
	criadoEm: string;
	customerDoc: string | null;
	descontoCent: number;
	/** Desconto da promoção por forma de pagamento. */
	descontoPromoCent?: number;
	promocaoId?: string | null;
	pediuNota: boolean;
	/** Cliente da venda (obrigatório no fiado). */
	customerId?: string | null;
	/** Comanda/mesa que esta venda fecha (adicional Mesas e comandas). */
	comandaId?: string | null;
	/** Orçamento / pré-venda finalizado por esta venda. */
	orcamentoId?: string | null;
	/** Comanda recebida sem internet pela cópia do caixa: hora dessa cópia. */
	comandaCopiaEm?: string | null;
	/** Pagamento parcial da comanda e os itens dela pagos nesta venda. */
	comandaParcial?: boolean;
	comandaItens?: { seq: number; qtdMilesimos: number }[];
	/** O cliente não quis pagar a taxa de serviço. */
	servicoTirado?: boolean;
	itens: { productId: string; qtdMilesimos: number; precoCent: number; descontoCent: number; descontoPromoCent?: number; promocaoId?: string | null }[];
	pagamentos: { forma: "DINHEIRO" | "PIX" | "CREDITO" | "DEBITO" | "FIADO" | "VALE"; valorCent: number; trocoCent: number; valeId?: string; pixCobrancaId?: string }[];
}

/** Versões anteriores guardavam a fila no localStorage: move para o IndexedDB uma única vez. */
const migradas = new Set<string>();
async function migrar(tenantId: string) {
	if (migradas.has(tenantId)) return;
	migradas.add(tenantId);
	const k = `pdv:fila:${tenantId}`;
	const antigas = localStorage.getItem(k);
	if (!antigas || !(await idbDisponivel())) return;
	for (const v of JSON.parse(antigas) as VendaLocal[]) await filaAdicionar(tenantId, v);
	localStorage.removeItem(k);
}

export async function lerFila(tenantId: string): Promise<VendaLocal[]> {
	await migrar(tenantId);
	return filaListar<VendaLocal>(tenantId);
}

export async function enfileirar(tenantId: string, v: VendaLocal) {
	await migrar(tenantId);
	await filaAdicionar(tenantId, v);
}

/** Uma sincronização por vez no aparelho (várias abas ou o timer junto com uma venda). */
async function exclusivo<T>(fn: () => Promise<T>): Promise<T> {
	const locks = (navigator as Navigator & { locks?: LockManager }).locks;
	return locks ? (locks.request("pdv-sync", fn) as Promise<T>) : fn();
}

/** Envia a fila ao servidor em lotes de 50. Retorna quantas ficaram pendentes. */
export async function sincronizar(tenantId: string): Promise<{ pendentes: number; erros: string[] }> {
	return exclusivo(async () => {
		const erros: string[] = [];
		let fila = await lerFila(tenantId);
		for (let lote = 0; fila.length && lote < 40; lote++) {
			try {
				const { result } = await api<{ result: { id: string; ok: boolean; erro?: string }[] }>("/sales/sync", { body: { sales: fila.slice(0, 50) } });
				// ok ou recusada definitivamente: sai da fila
				await filaRemover(tenantId, result.map((r) => r.id));
				erros.push(...result.filter((r) => !r.ok).map((r) => `${r.id.slice(0, 8)}: ${r.erro}`));
				if (!result.length) break;
			} catch {
				break; // offline: tenta de novo depois
			}
			fila = await lerFila(tenantId);
		}
		return { pendentes: (await lerFila(tenantId)).length, erros };
	});
}

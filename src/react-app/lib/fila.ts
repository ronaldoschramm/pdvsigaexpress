/**
 * Fila local de vendas: a venda é gravada no aparelho ANTES de ir ao servidor,
 * então nada se perde se a internet cair. (Sprint 3: migrar para IndexedDB/Dexie.)
 */
import { api } from "./api";

export interface VendaLocal {
	id: string;
	tipo: "GERENCIAL" | "FISCAL";
	criadoEm: string;
	customerDoc: string | null;
	descontoCent: number;
	pediuNota: boolean;
	itens: { productId: string; qtdMilesimos: number; precoCent: number; descontoCent: number }[];
	pagamentos: { forma: "DINHEIRO" | "PIX" | "CREDITO" | "DEBITO"; valorCent: number; trocoCent: number }[];
}

const KEY = (tenantId: string) => `pdv:fila:${tenantId}`;

export const lerFila = (tenantId: string): VendaLocal[] => JSON.parse(localStorage.getItem(KEY(tenantId)) ?? "[]");
const gravarFila = (tenantId: string, f: VendaLocal[]) => localStorage.setItem(KEY(tenantId), JSON.stringify(f));

export function enfileirar(tenantId: string, v: VendaLocal) {
	gravarFila(tenantId, [...lerFila(tenantId), v]);
}

/** Envia a fila ao servidor. Retorna quantas ficaram pendentes. */
export async function sincronizar(tenantId: string): Promise<{ pendentes: number; erros: string[] }> {
	const fila = lerFila(tenantId);
	if (!fila.length) return { pendentes: 0, erros: [] };
	try {
		const { result } = await api<{ result: { id: string; ok: boolean; erro?: string }[] }>("/sales/sync", { body: { sales: fila.slice(0, 50) } });
		const enviados = new Set(result.map((r) => r.id)); // ok ou recusado definitivamente: sai da fila
		const erros = result.filter((r) => !r.ok).map((r) => `${r.id.slice(0, 8)}: ${r.erro}`);
		const resto = lerFila(tenantId).filter((v) => !enviados.has(v.id));
		gravarFila(tenantId, resto);
		return { pendentes: resto.length, erros };
	} catch {
		return { pendentes: fila.length, erros: [] }; // offline: tenta de novo depois
	}
}

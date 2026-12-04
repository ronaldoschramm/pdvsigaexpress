import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { kvGet, kvSet } from "./idb";

export interface Cliente {
	id: string; nome: string; documento: string | null; telefone: string | null; endereco: string | null;
	limite_cent: number | null; saldo_cent: number; obs: string | null; ativo: number; criado_em: string; updated_at: string;
}

/** Quanto ainda cabe no fiado do cliente (null = sem limite). */
export const disponivel = (c: Cliente) => (c.limite_cent === null ? null : Math.max(c.limite_cent - c.saldo_cent, 0));

export const docFmt = (d: string) =>
	d.length === 11
		? d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4")
		: d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5");
export const telFmt = (t: string) => t.replace(/^(\d{2})(\d{4,5})(\d{4})$/, "($1) $2-$3");

/** Busca por nome, CPF/CNPJ ou telefone (só dígitos também casam). */
export function filtrarClientes(lista: Cliente[], termo: string) {
	const t = termo.trim().toLowerCase();
	const dig = t.replace(/\D/g, "");
	if (!t) return lista;
	return lista.filter((c) => c.nome.toLowerCase().includes(t) || (dig.length >= 3 && (`${c.documento ?? ""} ${c.telefone ?? ""}`.includes(dig))));
}

/** Clientes da loja guardados no aparelho: o caixa vende fiado mesmo sem internet. */
export function useClientes(tenantId: string) {
	const chave = `clientes:${tenantId}`;
	const [clientes, setClientes] = useState<Cliente[]>([]);
	const atualizar = useCallback(async () => {
		const cache = await kvGet<Cliente[]>(chave);
		if (cache?.length) setClientes(cache);
		try {
			const r = await api<{ clientes: Cliente[] }>("/clientes");
			await kvSet(chave, r.clientes);
			setClientes(r.clientes);
		} catch {
			/* offline: segue com a cópia do aparelho */
		}
	}, [chave]);
	useEffect(() => {
		const t = setTimeout(atualizar, 0);
		return () => clearTimeout(t);
	}, [atualizar]);

	/** Atualiza um cliente na lista e no aparelho (cadastro novo, venda no fiado ainda não sincronizada). */
	const guardar = useCallback(
		async (c: Cliente) => {
			const lista = ((await kvGet<Cliente[]>(chave)) ?? []).filter((x) => x.id !== c.id).concat(c).sort((a, b) => a.nome.localeCompare(b.nome));
			await kvSet(chave, lista);
			setClientes(lista);
		},
		[chave],
	);
	return { clientes, atualizar, guardar };
}

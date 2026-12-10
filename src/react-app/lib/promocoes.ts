import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { kvGet, kvSet } from "./idb";
import type { Promocao } from "../../worker/lib/promocoes";

export * from "../../worker/lib/promocoes";

/**
 * Promoções ativas guardadas no aparelho (IndexedDB), para o caixa aplicar mesmo sem internet.
 * Atualiza ao abrir e a cada 5 minutos; `agora` anda a cada 30 s para as promoções por horário.
 */
export function usePromocoes(tenantId: string) {
	const chave = `promocoes:${tenantId}`;
	const [promocoes, setPromocoes] = useState<Promocao[]>([]);
	const [agora, setAgora] = useState(() => new Date());
	const atualizar = useCallback(async () => {
		const cache = await kvGet<Promocao[]>(chave);
		if (cache) setPromocoes(cache);
		try {
			const r = await api<{ promocoes: Promocao[] }>("/promocoes/caixa");
			await kvSet(chave, r.promocoes);
			setPromocoes(r.promocoes);
		} catch {
			/* sem internet: fica a cópia do aparelho */
		}
	}, [chave]);
	useEffect(() => {
		void atualizar();
		const t = setInterval(() => void atualizar(), 5 * 60_000);
		const r = setInterval(() => setAgora(new Date()), 30_000);
		return () => (clearInterval(t), clearInterval(r));
	}, [atualizar]);
	return { promocoes, agora, atualizar };
}

/**
 * Armazenamento local do aparelho em IndexedDB (sem dependências).
 * - fila: vendas feitas e ainda não confirmadas pelo servidor (uma linha por venda, gravação atômica)
 * - kv: catálogo de produtos, sessão em cache etc.
 * Se o IndexedDB não estiver disponível (navegador antigo/modo restrito), cai para o localStorage.
 */

const NOME = "pdvexpress";
const VERSAO = 1;

let conexao: Promise<IDBDatabase> | null = null;

function abrir(): Promise<IDBDatabase> {
	if (!conexao) {
		conexao = new Promise<IDBDatabase>((ok, falha) => {
			if (typeof indexedDB === "undefined") return falha(new Error("sem IndexedDB"));
			const req = indexedDB.open(NOME, VERSAO);
			req.onupgradeneeded = () => {
				const db = req.result;
				if (!db.objectStoreNames.contains("fila")) db.createObjectStore("fila", { keyPath: "chave" }).createIndex("tenant", "tenantId");
				if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
			};
			req.onsuccess = () => {
				req.result.onversionchange = () => req.result.close();
				ok(req.result);
			};
			req.onerror = () => falha(req.error);
			req.onblocked = () => falha(new Error("IndexedDB bloqueado por outra aba"));
		}).catch((e) => {
			conexao = null;
			throw e;
		});
	}
	return conexao!;
}

function req<T>(r: IDBRequest<T>) {
	return new Promise<T>((ok, falha) => {
		r.onsuccess = () => ok(r.result);
		r.onerror = () => falha(r.error);
	});
}

async function tx<T>(store: string, modo: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
	const db = await abrir();
	return new Promise((ok, falha) => {
		const t = db.transaction(store, modo);
		const r = fn(t.objectStore(store));
		let resultado: T | undefined;
		if (r) r.onsuccess = () => (resultado = r.result);
		t.oncomplete = () => ok(resultado); // só confirma depois que o disco aceitou
		t.onerror = () => falha(t.error);
		t.onabort = () => falha(t.error ?? new Error("transação abortada"));
	});
}

/* ---------- kv ---------- */

export async function kvGet<T>(chave: string): Promise<T | undefined> {
	try {
		return (await tx<T>("kv", "readonly", (s) => s.get(chave) as IDBRequest<T>)) ?? undefined;
	} catch {
		const v = localStorage.getItem(`pdv:${chave}`);
		return v ? (JSON.parse(v) as T) : undefined;
	}
}

export async function kvSet(chave: string, valor: unknown) {
	try {
		await tx("kv", "readwrite", (s) => s.put(valor, chave));
	} catch {
		localStorage.setItem(`pdv:${chave}`, JSON.stringify(valor));
	}
}

/* ---------- fila de vendas ---------- */

interface LinhaFila<T> { chave: string; tenantId: string; criadoEm: string; venda: T }

export async function filaAdicionar<T extends { id: string; criadoEm: string }>(tenantId: string, venda: T) {
	try {
		await tx("fila", "readwrite", (s) => s.put({ chave: `${tenantId}:${venda.id}`, tenantId, criadoEm: venda.criadoEm, venda } satisfies LinhaFila<T>));
	} catch {
		const k = `pdv:fila:${tenantId}`;
		const f = JSON.parse(localStorage.getItem(k) ?? "[]") as T[];
		localStorage.setItem(k, JSON.stringify([...f.filter((v) => v.id !== venda.id), venda]));
	}
}

export async function filaListar<T>(tenantId: string): Promise<T[]> {
	try {
		const db = await abrir();
		const linhas = await req(db.transaction("fila").objectStore("fila").index("tenant").getAll(tenantId) as IDBRequest<LinhaFila<T>[]>);
		return linhas.sort((a, b) => a.criadoEm.localeCompare(b.criadoEm)).map((l) => l.venda);
	} catch {
		return JSON.parse(localStorage.getItem(`pdv:fila:${tenantId}`) ?? "[]") as T[];
	}
}

export async function filaRemover(tenantId: string, ids: string[]) {
	if (!ids.length) return;
	try {
		const db = await abrir();
		await new Promise<void>((ok, falha) => {
			const t = db.transaction("fila", "readwrite");
			for (const id of ids) t.objectStore("fila").delete(`${tenantId}:${id}`);
			t.oncomplete = () => ok();
			t.onerror = () => falha(t.error);
		});
	} catch {
		const k = `pdv:fila:${tenantId}`;
		const f = JSON.parse(localStorage.getItem(k) ?? "[]") as { id: string }[];
		localStorage.setItem(k, JSON.stringify(f.filter((v) => !ids.includes(v.id))));
	}
}

/**
 * Pede ao navegador para não apagar os dados do aparelho quando o disco enche
 * (sem isso, a fila de vendas offline poderia ser descartada).
 */
export async function pedirArmazenamentoPersistente() {
	try {
		if (navigator.storage?.persisted && !(await navigator.storage.persisted())) await navigator.storage.persist();
	} catch {
		/* sem suporte */
	}
}

/** true se o IndexedDB abriu (senão, tudo está indo para o localStorage). */
export async function idbDisponivel() {
	try {
		await abrir();
		return true;
	} catch {
		return false;
	}
}

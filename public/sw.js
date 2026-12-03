/*
 * Service worker do PDV SigaExpress: guarda o app (HTML, JS, CSS, ícones) no aparelho
 * para o caixa abrir e vender mesmo sem internet.
 * - Página: rede primeiro (sempre a versão mais nova); sem rede, a cópia guardada.
 * - /assets/*: têm hash no nome (nunca mudam), então vêm do cache.
 * - /api/*: nunca passa por aqui. As vendas offline ficam na fila do IndexedDB.
 */
const CACHE = "pdv-app-v4";
const FIXOS = ["/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png", "/icons/favicon-48.png"];

/** Guarda a página atual e todos os arquivos que ela usa; numa versão nova, apaga os da anterior. */
async function guardarApp(resposta) {
	const cache = await caches.open(CACHE);
	const html = await resposta.clone().text();
	const assets = [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]))];
	const faltando = [];
	for (const a of [...assets, ...FIXOS]) if (!(await cache.match(a, { ignoreVary: true }))) faltando.push(a);
	await cache.addAll(faltando);
	// Mesma versão do app: mantém também os arquivos carregados sob demanda (ex.: leitor de código de barras)
	const anterior = await cache.match("/", { ignoreVary: true });
	const mesmaVersao = anterior ? (await anterior.text()) === html : false;
	await cache.put("/", resposta);
	if (mesmaVersao) return;
	for (const req of await cache.keys()) {
		const p = new URL(req.url).pathname;
		if (p.startsWith("/assets/") && !assets.includes(p)) await cache.delete(req);
	}
}

self.addEventListener("install", (e) => {
	e.waitUntil(
		fetch("/", { cache: "no-store" })
			.then((r) => (r.ok ? guardarApp(r) : undefined))
			.then(() => self.skipWaiting()),
	);
});

self.addEventListener("activate", (e) => {
	e.waitUntil(
		caches
			.keys()
			.then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
			.then(() => self.clients.claim()),
	);
});

self.addEventListener("fetch", (e) => {
	const req = e.request;
	if (req.method !== "GET") return;
	const url = new URL(req.url);
	if (url.origin !== location.origin || url.pathname.startsWith("/api/")) return;

	if (req.mode === "navigate") {
		e.respondWith(
			(async () => {
				try {
					const rede = await fetch(req, { signal: AbortSignal.timeout(5000) });
					if (rede.ok && url.pathname === "/") e.waitUntil(guardarApp(rede.clone()).catch(() => undefined));
					return rede;
				} catch {
					const cache = await caches.open(CACHE);
					return (await cache.match("/", { ignoreVary: true })) ?? new Response("PDV SigaExpress: sem internet e sem cópia do app neste aparelho.", { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } });
				}
			})(),
		);
		return;
	}

	if (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/icons/") || url.pathname === "/manifest.webmanifest") {
		e.respondWith(
			(async () => {
				const cache = await caches.open(CACHE);
				// ignoreVary: o <script crossorigin> manda Origin e a resposta guardada tem Vary — sem isso não acharia offline
				const guardado = await cache.match(req.url, { ignoreVary: true });
				if (guardado) return guardado;
				const rede = await fetch(req);
				if (rede.ok) e.waitUntil(cache.put(req, rede.clone()));
				return rede;
			})(),
		);
	}
});

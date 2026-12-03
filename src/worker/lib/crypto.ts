const enc = new TextEncoder();

const b64 = (buf: ArrayBuffer | Uint8Array) =>
	btoa(String.fromCharCode(...new Uint8Array(buf instanceof Uint8Array ? buf : new Uint8Array(buf))));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export const uuid = () => crypto.randomUUID();

export function randomToken(bytes = 32): string {
	const a = new Uint8Array(bytes);
	crypto.getRandomValues(a);
	return b64(a).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function sha256(s: string): Promise<string> {
	return b64(await crypto.subtle.digest("SHA-256", enc.encode(s)));
}

// PBKDF2: iterações moderadas para caber no orçamento de CPU do plano Free.
const ITER = 60_000;

export async function hashSecret(secret: string): Promise<string> {
	const salt = new Uint8Array(16);
	crypto.getRandomValues(salt);
	const bits = await pbkdf2(secret, salt, ITER);
	return `pbkdf2$${ITER}$${b64(salt)}$${b64(bits)}`;
}

export async function verifySecret(secret: string, stored: string | null): Promise<boolean> {
	if (!stored) return false;
	const [alg, iter, salt, hash] = stored.split("$");
	if (alg !== "pbkdf2") return false;
	const bits = new Uint8Array(await pbkdf2(secret, unb64(salt), Number(iter)));
	const expected = unb64(hash);
	if (bits.length !== expected.length) return false;
	let diff = 0;
	for (let i = 0; i < bits.length; i++) diff |= bits[i] ^ expected[i];
	return diff === 0;
}

async function pbkdf2(secret: string, salt: Uint8Array, iterations: number) {
	const key = await crypto.subtle.importKey("raw", enc.encode(secret), "PBKDF2", false, ["deriveBits"]);
	return crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
}

// AES-GCM para segredos por tenant (token DevNota). Chave mestra em secret do Worker.
async function aesKey(env: Env) {
	const raw = (env as unknown as { SECRETS_KEY?: string }).SECRETS_KEY;
	if (!raw) throw new Error("SECRETS_KEY não configurada (wrangler secret put SECRETS_KEY)");
	return crypto.subtle.importKey("raw", unb64(raw), "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptSecret(env: Env, plain: string): Promise<string> {
	const iv = new Uint8Array(12);
	crypto.getRandomValues(iv);
	const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(env), enc.encode(plain));
	return `${b64(iv)}.${b64(ct)}`;
}

export async function decryptSecret(env: Env, stored: string): Promise<string> {
	const [iv, ct] = stored.split(".");
	const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await aesKey(env), unb64(ct));
	return new TextDecoder().decode(pt);
}

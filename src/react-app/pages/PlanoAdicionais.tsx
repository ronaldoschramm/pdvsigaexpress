import PlanoLoja from "./PlanoLoja";
import Adicionais from "../components/Adicionais";

/** Plano e adicionais: plano da loja, notas avulsas e os módulos para testar e contratar. Separado de Configurações. */
export default function PlanoAdicionais({ onMudou }: { onMudou: () => void }) {
	return (
		<div className="h-full overflow-auto p-2 sm:p-3">
			<div className="mx-auto max-w-2xl space-y-4">
				<PlanoLoja onMudou={onMudou} />
				<Adicionais onMudou={onMudou} />
			</div>
		</div>
	);
}

import { useRef, useState } from 'react';
import { baixarModelo, lerPlanilha, type TipoImportacao } from '../lib/importar';

const TEXTO: Record<TipoImportacao, string> = {
  diario: 'Aceita o RDO em Excel (abas "Produção" e "Dias") ou uma planilha simples. Produção: Data, Etapa (código), Local (nome da fachada/área), Prumada (ex.: 3 ou 1-4), Pavimento inicial, Pavimento final, Quantidade, Equipe, Observação. Use o trecho (prumada + pavimentos) OU a quantidade.',
  orcamento: 'Colunas reconhecidas: Código, Descrição, Unidade, Quantidade, Preço unitário (ou Preço total), Custo unitário (ou Custo total), Execução (Própria / Terceirizada / Mista), Responsável, Início, Fim.',
  andamento: 'Colunas reconhecidas: Data, Código ou Etapa, % Acumulado, Observação. A etapa é localizada pelo código ou pela descrição da planilha orçamentária.',
  financeiro:
    'Lê a aba de despesas e a aba "Receitas" (ou "Recebimentos"/"Entradas"): o tipo vem do nome da aba. Colunas: Data, Valor, Descrição, Categoria e Etapa (opcionais). Para o índice de consumo dos insumos, inclua Quantidade e Unidade (ex.: 100 kg de rejunte). Numa aba só, use a coluna Tipo (Despesa/Receita) ou Entrada/Saída. Pode importar sempre a mesma planilha atualizada: o aplicativo guarda até que linha de cada aba já foi computada e só lança o que vier depois. Na primeira vez (ou se a linha marcada for alterada), confere lançamento por lançamento para não duplicar.',
};

/** Botão de importação de planilha Excel/CSV com retorno de avisos. */
export default function Importador({
  tipo,
  aoImportar,
  aoImportarArquivo,
  rotulo = 'Importar do Excel',
}: {
  tipo: TipoImportacao;
  aoImportar?: (linhas: Record<string, unknown>[]) => { qtd: number; avisos: string[] };
  /** Alternativa: recebe o arquivo inteiro (para planilhas com várias abas). */
  aoImportarArquivo?: (arquivo: File) => Promise<{ qtd: number; avisos: string[] }>;
  rotulo?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [res, setRes] = useState<{ qtd: number; avisos: string[] } | null>(null);
  const [erro, setErro] = useState('');
  const [ajuda, setAjuda] = useState(false);

  return (
    <div>
      <div className="linha">
        <button className="btn sec" onClick={() => ref.current?.click()}>
          {rotulo}
        </button>
        <button className="btn sec mini" onClick={async () => setErro((await baixarModelo(tipo)) ?? '')}>
          Baixar modelo
        </button>
        <button className="btn sec mini" onClick={() => setAjuda((x) => !x)}>
          ?
        </button>
        <input
          ref={ref}
          type="file"
          accept=".xlsx,.xls,.csv,.ods"
          style={{ display: 'none' }}
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            setErro('');
            try {
              if (aoImportarArquivo) setRes(await aoImportarArquivo(f));
              else if (aoImportar) setRes(aoImportar(await lerPlanilha(f)));
            } catch (err) {
              setRes(null);
              setErro(`Não foi possível ler o arquivo: ${(err as Error).message}`);
            }
          }}
        />
      </div>
      {ajuda && <div className="muted peq" style={{ marginTop: '.4rem' }}>{TEXTO[tipo]}</div>}
      {erro && <div className="aviso">{erro}</div>}
      {res && (
        <>
          <div className="sucesso">{res.qtd} registro(s) importado(s).</div>
          {res.avisos.length > 0 && (
            <div className="aviso">
              {res.avisos.slice(0, 8).map((a, k) => (
                <div key={k}>{a}</div>
              ))}
              {res.avisos.length > 8 && <div>… e mais {res.avisos.length - 8} aviso(s).</div>}
            </div>
          )}
        </>
      )}
    </div>
  );
}

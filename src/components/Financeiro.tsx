import { useMemo, useState } from 'react';
import type { AnaliseObra } from '../lib/calc';
import { fmtData, fmtMoeda, fmtPct, hojeISO, uid } from '../lib/format';
import { importarFinanceiroIncremental, lerPlanilhaFinanceira, paraNumero, type RevisaoAba } from '../lib/importar';
import RevisaoImportacao from './RevisaoImportacao';
import type { Lancamento, Obra } from '../lib/types';
import { CATEGORIAS_DESPESA, CATEGORIAS_RECEITA, ROTULO_CATEGORIA } from '../lib/types';
import Importador from './Importador';
import { Kpi } from './ui';
import ReceitasDespesas from './ReceitasDespesas';
import ApropriacaoCard from './Apropriacao';

type Props = { obra: Obra; analise: AnaliseObra; atualizar: (fn: (o: Obra) => Obra) => void };

const vazio = (): Omit<Lancamento, 'id' | 'valor'> & { valor: string } => ({
  data: hojeISO(),
  tipo: 'despesa',
  itemId: '',
  categoria: 'material',
  descricao: '',
  valor: '',
});

export default function Financeiro({ obra, analise: a, atualizar }: Props) {
  const [f, setF] = useState(vazio);
  const [filtroTipo, setFiltroTipo] = useState<'todos' | 'despesa' | 'receita'>('todos');
  const [filtroItem, setFiltroItem] = useState('');
  const [revisao, setRevisao] = useState<RevisaoAba[]>([]);

  const salvar = () => {
    const valor = paraNumero(f.valor);
    if (!valor || !f.data) return;
    const l: Lancamento = { ...f, id: uid(), valor: Math.abs(valor), itemId: f.itemId || undefined };
    atualizar((o) => ({ ...o, lancamentos: [...o.lancamentos, l] }));
    setF((x) => ({ ...vazio(), data: x.data, tipo: x.tipo, categoria: x.categoria, itemId: x.itemId }));
  };

  const lista = useMemo(
    () =>
      [...obra.lancamentos]
        .filter((l) => filtroTipo === 'todos' || l.tipo === filtroTipo)
        .filter((l) => !filtroItem || (filtroItem === '_sem' ? !l.itemId : l.itemId === filtroItem))
        .sort((x, y) => (x.data < y.data ? 1 : -1)),
    [obra.lancamentos, filtroTipo, filtroItem],
  );


  const nomeItem = (id?: string) => {
    if (!id) return <span className="muted">sem etapa</span>;
    const i = obra.itens.find((x) => x.id === id);
    return i ? `${i.codigo} ${i.descricao}` : <span className="muted">(excluída)</span>;
  };

  return (
    <>
      <div className="grade g4" style={{ marginBottom: '1rem' }}>
        <Kpi rotulo="Recebido do cliente" valor={fmtMoeda(a.receitas)} sub={`${fmtPct((a.receitas / (a.valorContrato || 1)) * 100)} do contrato`} tom="info" />
        <Kpi rotulo="Gasto na obra" valor={fmtMoeda(a.despesas)} sub={`${fmtPct((a.despesas / (a.custoPrevistoTotal || 1)) * 100)} do custo orçado`} tom="info" />
        <Kpi
          rotulo="Encontro de contas"
          valor={<span className={a.saldoCaixa < 0 ? 'neg' : 'pos'}>{fmtMoeda(a.saldoCaixa)}</span>}
          sub={a.saldoCaixa < 0 ? 'Deficitário: a empresa está bancando a obra' : 'Superavitário'}
          tom={a.saldoCaixa < 0 ? 'atencao' : 'ok'}
        />
        <Kpi rotulo="A receber pelo executado" valor={fmtMoeda(a.aReceber)} sub="Executado (preço de venda) − recebido" tom={a.aReceber > 0 ? 'atencao' : 'ok'} />
      </div>

      <ReceitasDespesas obra={obra} analise={a} />

      <div className="card">
        <div className="linha entre">
          <div>
            <h2>Novo lançamento</h2>
            <div className="linha" style={{ margin: '.3rem 0' }}>
              <button className={`btn mini ${f.tipo === 'receita' ? '' : 'sec'}`} onClick={() => setF((x) => ({ ...x, tipo: 'receita', categoria: 'medicao', itemId: '' }))}>
                + Receita (recebimento do cliente)
              </button>
              <button className={`btn mini ${f.tipo === 'despesa' ? '' : 'sec'}`} onClick={() => setF((x) => ({ ...x, tipo: 'despesa', categoria: 'material' }))}>
                + Despesa (custo)
              </button>
            </div>
            <div className="muted peq">
              Pode deixar a despesa sem etapa: ela é rateada automaticamente entre as etapas pela produção medida no mês. Escolha a etapa só quando o
              gasto for claramente de um serviço.
            </div>
          </div>
          <Importador
            tipo="financeiro"
            rotulo="Importar planilha (despesas e receitas)"
            aoImportarArquivo={async (arquivo) => {
              const { linhas, abas } = await lerPlanilhaFinanceira(arquivo);
              const { novos, avisos, marcas, revisao: rev, linhasMudaram } = importarFinanceiroIncremental(obra, linhas, hojeISO());
              const nRec = novos.filter((r) => r.tipo === 'receita').length;
              avisos.unshift(`Abas lidas: ${abas.join(', ')} — entraram ${novos.length - nRec} despesa(s) e ${nRec} receita(s) novas.`);
              if (rev.length) avisos.unshift('Há lançamentos antigos alterados na planilha: confira no quadro "Conferência dos lançamentos já computados" logo abaixo.');
              atualizar((o) => ({
                ...o,
                lancamentos: [
                  ...o.lancamentos.map((l) => (linhasMudaram.has(l.id) && l.origem ? { ...l, origem: { ...l.origem, linha: linhasMudaram.get(l.id)! } } : l)),
                  ...novos,
                ],
                importacoesFinanceiras: marcas,
              }));
              setRevisao(rev);
              return { qtd: novos.length, avisos };
            }}
          />
          {Object.values(obra.importacoesFinanceiras ?? {}).length > 0 && (
            <div className="muted peq" style={{ marginTop: '.3rem' }}>
              <b>Já computado da planilha:</b>{' '}
              {Object.values(obra.importacoesFinanceiras ?? {})
                .map((m) => `${m.aba} até a linha ${m.linha}${m.data ? ` (${fmtData(m.data)})` : ''}`)
                .join(' · ')}
              . Ao importar a planilha atualizada, só entram as linhas abaixo dessas.{' '}
              <button
                className="btn sec mini"
                title="Esquece o marcador: a próxima importação confere a planilha inteira, lançamento por lançamento, sem duplicar"
                onClick={() => atualizar((o) => ({ ...o, importacoesFinanceiras: undefined }))}
              >
                Conferir a planilha inteira na próxima
              </button>
            </div>
          )}
          {revisao.length > 0 && (
            <div style={{ marginTop: '.6rem' }}>
              <RevisaoImportacao revisao={revisao} atualizar={atualizar} fechar={() => setRevisao([])} />
            </div>
          )}
        </div>
        <div className="form" style={{ marginTop: '.75rem' }}>
          <label className="campo">
            Tipo
            <select
              value={f.tipo}
              onChange={(e) => {
                const tipo = e.target.value as Lancamento['tipo'];
                setF((x) => ({ ...x, tipo, categoria: tipo === 'receita' ? 'medicao' : 'material' }));
              }}
            >
              <option value="despesa">Despesa (saída)</option>
              <option value="receita">Receita (entrada)</option>
            </select>
          </label>
          <label className="campo">
            Data
            <input type="date" value={f.data} onChange={(e) => setF((x) => ({ ...x, data: e.target.value }))} />
          </label>
          <label className="campo">
            Categoria
            <select value={f.categoria} onChange={(e) => setF((x) => ({ ...x, categoria: e.target.value as Lancamento['categoria'] }))}>
              {(f.tipo === 'despesa' ? CATEGORIAS_DESPESA : CATEGORIAS_RECEITA).map((c) => (
                <option key={c} value={c}>
                  {ROTULO_CATEGORIA[c]}
                </option>
              ))}
            </select>
          </label>
          <label className="campo">
            Etapa da planilha
            <select value={f.itemId} onChange={(e) => setF((x) => ({ ...x, itemId: e.target.value }))}>
              <option value="">— sem etapa / indireto —</option>
              {obra.itens.filter((i) => i.quantidade > 0 || i.id === f.itemId).map((i) => (
                <option key={i.id} value={i.id}>
                  {i.codigo} {i.descricao}
                </option>
              ))}
            </select>
          </label>
          <label className="campo largo">
            Descrição
            <input value={f.descricao} onChange={(e) => setF((x) => ({ ...x, descricao: e.target.value }))} placeholder="Fornecedor, nota fiscal, medição nº..." />
          </label>
          <label className="campo">
            Valor (R$)
            <input inputMode="decimal" value={f.valor} onChange={(e) => setF((x) => ({ ...x, valor: e.target.value }))} onKeyDown={(e) => e.key === 'Enter' && salvar()} />
          </label>
          <div className="campo" style={{ justifyContent: 'flex-end' }}>
            <button className="btn" onClick={salvar}>
              Lançar
            </button>
          </div>
        </div>
      </div>

      <ApropriacaoCard obra={obra} analise={a} atualizar={atualizar} />

      <div className="card">
        <div className="linha entre">
          <h2>Lançamentos ({lista.length})</h2>
          <div className="linha">
            <select value={filtroTipo} onChange={(e) => setFiltroTipo(e.target.value as typeof filtroTipo)} style={{ width: 'auto' }}>
              <option value="todos">Todos</option>
              <option value="despesa">Despesas</option>
              <option value="receita">Receitas</option>
            </select>
            <select value={filtroItem} onChange={(e) => setFiltroItem(e.target.value)} style={{ width: 'auto', maxWidth: 260 }}>
              <option value="">Todas as etapas</option>
              <option value="_sem">Sem etapa</option>
              {obra.itens.filter((i) => i.quantidade > 0 || obra.lancamentos.some((l) => l.itemId === i.id)).map((i) => (
                <option key={i.id} value={i.id}>
                  {i.codigo} {i.descricao}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="tabela-wrap" style={{ maxHeight: 480 }}>
          <table>
            <thead>
              <tr>
                <th>Data</th>
                <th>Tipo</th>
                <th>Categoria</th>
                <th>Etapa</th>
                <th>Descrição</th>
                <th className="num">Valor</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {lista.map((l) => (
                <tr key={l.id}>
                  <td>{fmtData(l.data)}</td>
                  <td className={l.tipo === 'receita' ? 'pos' : 'neg'}>{l.tipo === 'receita' ? 'Receita' : 'Despesa'}</td>
                  <td className="peq">{ROTULO_CATEGORIA[l.categoria] ?? l.categoria}</td>
                  <td className="peq">
                    <select
                      value={l.itemId ?? ''}
                      onChange={(e) =>
                        atualizar((o) => ({
                          ...o,
                          lancamentos: o.lancamentos.map((x) => (x.id === l.id ? { ...x, itemId: e.target.value || undefined } : x)),
                        }))
                      }
                      style={{ maxWidth: 220 }}
                      title="Apropriar a uma etapa"
                    >
                      <option value="">{l.tipo === 'despesa' && obra.apropriacao !== 'manual' ? '— rateio automático —' : '— sem etapa —'}</option>
                      {obra.itens.filter((i) => i.quantidade > 0 || i.id === l.itemId).map((i) => (
                        <option key={i.id} value={i.id}>
                          {i.codigo} {i.descricao}
                        </option>
                      ))}
                    </select>
                    {l.itemId && !obra.itens.some((i) => i.id === l.itemId) && nomeItem(l.itemId)}
                  </td>
                  <td>{l.descricao}</td>
                  <td className={`num ${l.tipo === 'receita' ? 'pos' : ''}`}>{fmtMoeda(l.valor)}</td>
                  <td>
                    <button className="btn perigo mini" onClick={() => atualizar((o) => ({ ...o, lancamentos: o.lancamentos.filter((x) => x.id !== l.id) }))}>
                      ✕
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

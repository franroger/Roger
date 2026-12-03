import { useState } from 'react';
import { fmtData, fmtMoeda } from '../lib/format';
import { aplicarRevisao, type RevisaoAba } from '../lib/importar';
import type { Lancamento, Obra } from '../lib/types';
import { ROTULO_CATEGORIA } from '../lib/types';

type Props = { revisao: RevisaoAba[]; atualizar: (fn: (o: Obra) => Obra) => void; fechar: () => void };

const resumo = (l: Lancamento) =>
  `${fmtData(l.data)} · ${l.descricao || '(sem descrição)'} · ${fmtMoeda(l.valor)}${l.quantidade ? ` · ${l.quantidade} ${l.unidade ?? ''}` : ''}`;

function valorCampo(l: Lancamento, campo: string): string {
  switch (campo) {
    case 'data':
      return fmtData(l.data);
    case 'valor':
      return fmtMoeda(l.valor);
    case 'descrição':
      return l.descricao || '—';
    case 'quantidade':
      return l.quantidade ? String(l.quantidade) : '—';
    case 'unidade':
      return l.unidade || '—';
    case 'categoria':
      return ROTULO_CATEGORIA[l.categoria] ?? l.categoria;
    case 'tipo':
      return l.tipo === 'despesa' ? 'Despesa' : 'Receita';
    default:
      return '';
  }
}

/** Conferência das linhas já computadas: mostra o que mudou na planilha e aplica só o que for aprovado. */
export default function RevisaoImportacao({ revisao, atualizar, fechar }: Props) {
  // marcados: alterações e inclusões vêm marcadas; exclusões vêm desmarcadas (apagar exige decisão)
  const [marc, setMarc] = useState<Set<string>>(
    () => new Set(revisao.flatMap((r) => [...r.alterados.map((a) => a.atual.id), ...r.incluidos.map((l) => l.id)])),
  );
  const alternar = (id: string) => setMarc((s) => (s.has(id) ? (s.delete(id), new Set(s)) : new Set(s.add(id))));
  const todos = revisao.flatMap((r) => [...r.alterados.map((a) => a.atual.id), ...r.incluidos.map((l) => l.id), ...r.removidos.map((l) => l.id)]);

  const aplicar = () => {
    const alt = revisao.flatMap((r) => r.alterados.filter((a) => marc.has(a.atual.id)));
    const inc = revisao.flatMap((r) => r.incluidos.filter((l) => marc.has(l.id)));
    const rem = revisao.flatMap((r) => r.removidos.filter((l) => marc.has(l.id)));
    atualizar((o) => ({ ...o, lancamentos: aplicarRevisao(o.lancamentos, alt, inc, rem) }));
    fechar();
  };

  const caixa = (id: string) => <input type="checkbox" checked={marc.has(id)} onChange={() => alternar(id)} aria-label="Aplicar" />;

  return (
    <div className="card" style={{ borderLeft: '4px solid var(--alerta, #d97706)' }}>
      <h2>Conferência dos lançamentos já computados</h2>
      <div className="muted peq">
        A planilha importada tem diferenças em linhas que já estavam no aplicativo. Nada foi alterado ainda: marque o que deve ser aplicado. Etapa e
        parcela escolhidas no aplicativo são mantidas.
      </div>
      {revisao.map((r) => (
        <div key={r.aba} style={{ marginTop: '.6rem' }}>
          <b>Aba {r.aba}</b>
          <div className="tabela-wrap">
            <table>
              <thead>
                <tr>
                  <th></th>
                  <th>Situação</th>
                  <th>Linha</th>
                  <th>No aplicativo</th>
                  <th>Na planilha agora</th>
                </tr>
              </thead>
              <tbody>
                {r.alterados.map((a) => (
                  <tr key={a.atual.id}>
                    <td>{caixa(a.atual.id)}</td>
                    <td className="neg peq">Alterado: {a.campos.join(', ')}</td>
                    <td className="peq">{a.novo.origem?.linha}</td>
                    <td className="peq">
                      {a.campos.map((c) => (
                        <div key={c}>
                          {c}: <s>{valorCampo(a.atual, c)}</s>
                        </div>
                      ))}
                      <div className="muted">{resumo(a.atual)}</div>
                    </td>
                    <td className="peq">
                      {a.campos.map((c) => (
                        <div key={c}>
                          {c}: <b>{valorCampo(a.novo, c)}</b>
                        </div>
                      ))}
                    </td>
                  </tr>
                ))}
                {r.incluidos.map((l) => (
                  <tr key={l.id}>
                    <td>{caixa(l.id)}</td>
                    <td className="peq">Incluído no meio da planilha</td>
                    <td className="peq">{l.origem?.linha}</td>
                    <td className="peq muted">—</td>
                    <td className="peq">{resumo(l)}</td>
                  </tr>
                ))}
                {r.removidos.map((l) => (
                  <tr key={l.id}>
                    <td>{caixa(l.id)}</td>
                    <td className="neg peq">Sumiu da planilha (marque para excluir do aplicativo)</td>
                    <td className="peq">{l.origem?.linha}</td>
                    <td className="peq">{resumo(l)}</td>
                    <td className="peq muted">—</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}
      <div className="linha" style={{ marginTop: '.6rem' }}>
        <button className="btn" onClick={aplicar} disabled={!marc.size}>
          Aplicar {marc.size} marcado(s)
        </button>
        <button className="btn sec" onClick={() => setMarc(new Set(todos))}>
          Marcar todos
        </button>
        <button className="btn sec" onClick={fechar}>
          Ignorar por agora
        </button>
      </div>
      <div className="muted peq" style={{ marginTop: '.3rem' }}>
        Se ignorar, as diferenças aparecem de novo na próxima importação.
      </div>
    </div>
  );
}

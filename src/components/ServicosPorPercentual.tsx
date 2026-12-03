import { useState } from 'react';
import { executadoItem, planejadoItem } from '../lib/calc';
import { fmtData, fmtPct, hojeISO, uid } from '../lib/format';
import { paraNumero } from '../lib/importar';
import { ehAdministracao, vaiNoMapa } from '../lib/producao';
import type { ItemOrcamento, Medicao, Obra } from '../lib/types';
import { BarraAvanco } from './ui';

type Props = { obra: Obra; atualizar: (fn: (o: Obra) => Obra) => void };

/**
 * Serviços que não vão no mapa da fachada: administração/preliminares e execução sem mapa.
 * O usuário informa o % pronto (acumulado); itens de administração mensais podem acompanhar o cronograma sozinhos.
 */
export default function ServicosPorPercentual({ obra, atualizar }: Props) {
  const [data, setData] = useState(hojeISO());
  const [valores, setValores] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState('');

  const fora = obra.itens.filter((i) => i.quantidade > 0 && !vaiNoMapa(obra, i));
  const adm = fora.filter(ehAdministracao);
  const exec = fora.filter((i) => !ehAdministracao(i));
  if (!fora.length) return null;

  const setItem = (id: string, patch: Partial<ItemOrcamento>) => atualizar((o) => ({ ...o, itens: o.itens.map((x) => (x.id === id ? { ...x, ...patch } : x)) }));

  const salvar = () => {
    const novos: Medicao[] = [];
    for (const [itemId, txt] of Object.entries(valores)) {
      if (!txt.trim()) continue;
      novos.push({ id: uid(), data, itemId, percentual: Math.min(100, Math.max(0, paraNumero(txt))) });
    }
    if (!novos.length) {
      setMsg('Digite o % pronto de pelo menos um serviço.');
      return;
    }
    atualizar((o) => ({
      ...o,
      // um registro por serviço e data: o novo substitui o da mesma data
      medicoes: [...o.medicoes.filter((m) => !novos.some((n) => n.itemId === m.itemId && n.data === m.data)), ...novos],
    }));
    setValores({});
    setMsg(`${novos.length} serviço(s) atualizados em ${fmtData(data)}.`);
  };

  const tabela = (titulo: string, itens: ItemOrcamento[], administracao: boolean) =>
    itens.length > 0 && (
      <>
        <h3 style={{ marginTop: '1rem' }}>{titulo}</h3>
        <div className="tabela-wrap">
          <table>
            <thead>
              <tr>
                <th>Serviço</th>
                <th>Grupo</th>
                <th className="num">Previsto hoje</th>
                <th className="num">Pronto até agora</th>
                <th style={{ minWidth: 110 }}></th>
                <th className="num">Novo % pronto</th>
                {administracao && <th title="O % acompanha o cronograma sozinho (serviços cobrados por mês)">Automático</th>}
              </tr>
            </thead>
            <tbody>
              {itens.map((i) => {
                const prev = planejadoItem(i, data);
                const atual = executadoItem(obra, i.id, data);
                return (
                  <tr key={i.id}>
                    <td>
                      <b>{i.codigo}</b> {i.descricao}
                      {i.locais?.length ? <div className="peq muted">Também no “Quadro de avanço por local e fase”</div> : null}
                    </td>
                    <td>
                      <select
                        id={`grupo-${i.id}`}
                        value={ehAdministracao(i) ? 'administracao' : 'execucao'}
                        onChange={(e) => setItem(i.id, { grupo: e.target.value as ItemOrcamento['grupo'] })}
                        aria-label={`Grupo de ${i.codigo}`}
                      >
                        <option value="administracao">Administração</option>
                        <option value="execucao">Execução</option>
                      </select>
                    </td>
                    <td className="num">{fmtPct(prev, 0)}</td>
                    <td className="num">{fmtPct(atual, 0)}</td>
                    <td>
                      <BarraAvanco planejado={prev} executado={atual} />
                    </td>
                    <td className="num">
                      {i.avancoAutomatico ? (
                        <span className="muted peq">pelo cronograma</span>
                      ) : (
                        <input
                          id={`pct-${i.id}`}
                          inputMode="decimal"
                          style={{ width: 80, textAlign: 'right' }}
                          placeholder={String(Math.round(atual))}
                          value={valores[i.id] ?? ''}
                          onChange={(e) => setValores((v) => ({ ...v, [i.id]: e.target.value }))}
                          aria-label={`% pronto de ${i.codigo}`}
                        />
                      )}
                    </td>
                    {administracao && (
                      <td>
                        <input
                          type="checkbox"
                          style={{ width: 'auto' }}
                          checked={!!i.avancoAutomatico}
                          onChange={(e) => setItem(i.id, { avancoAutomatico: e.target.checked || undefined })}
                          aria-label={`${i.codigo} automático pelo cronograma`}
                        />
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </>
    );

  return (
    <div className="card">
      <h2>Serviços por percentual</h2>
      <div className="muted peq">
        Serviços que não ficam no mapa da fachada. Digite o <b>% pronto acumulado</b> (o total até a data, não só o do período) e salve. Nos serviços de
        administração cobrados por mês (taxa de administração, aluguel de andaime), marque <b>Automático</b> para o % acompanhar o cronograma.
      </div>
      {tabela('Administração e serviços preliminares', adm, true)}
      {tabela('Outros serviços de execução (sem mapa)', exec, false)}
      <div className="linha" style={{ marginTop: '.75rem', alignItems: 'flex-end' }}>
        <label className="campo" style={{ maxWidth: 170 }}>
          Data
          <input id="pct-data" type="date" value={data} onChange={(e) => setData(e.target.value)} />
        </label>
        <button className="btn" onClick={salvar}>
          Salvar percentuais
        </button>
        {msg && <span className="peq">{msg}</span>}
      </div>
    </div>
  );
}

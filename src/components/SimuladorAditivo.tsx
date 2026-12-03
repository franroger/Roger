import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { valorVenda } from '../lib/calc';
import { addDias, diffDias, fmtData, fmtMoeda, fmtNum, fmtPct, hojeISO, uid } from '../lib/format';
import { paraNumero } from '../lib/importar';
import { useStore } from '../lib/store';
import type { ItemOrcamento, Obra } from '../lib/types';

type Modo = 'ritmo' | 'prazo';

/**
 * Simula um aditivo: novas quantidades por item, mantendo os preços unitários.
 * - "Manter o ritmo": a duração de cada item cresce na proporção da quantidade.
 * - "Manter o prazo": as datas não mudam (exige reforço de equipe).
 * Itens marcados "por mês" (administração, locação) acompanham a mudança do prazo da obra.
 */
export default function SimuladorAditivo({ obra }: { obra: Obra }) {
  const { salvarObra } = useStore();
  const navegar = useNavigate();
  const [aberto, setAberto] = useState(false);
  const [qtd, setQtd] = useState<Record<string, string>>({});
  const [mensais, setMensais] = useState<Set<string>>(() => new Set(obra.itens.filter((i) => /administra|aluguel|loca[çc][ãa]o mensal|supervis|tapume|sinaliza|ca[çc]amba|tela/i.test(i.descricao) && i.unidade === 'vb').map((i) => i.id)));
  const [sel, setSel] = useState<Set<string>>(() => new Set(obra.itens.filter((i) => i.unidade !== 'vb' && i.unidade !== 'und').map((i) => i.id)));
  const [fator, setFator] = useState('2');
  const [modo, setModo] = useState<Modo>('ritmo');
  const [msg, setMsg] = useState('');

  const novaQtd = (i: ItemOrcamento) => (qtd[i.id] !== undefined && qtd[i.id].trim() !== '' ? paraNumero(qtd[i.id]) : i.quantidade);

  const sim = useMemo(() => {
    const fimObra = obra.dataFim;
    // 1) itens com nova quantidade: novas datas pelo ritmo
    let novoFim = fimObra;
    const itens = obra.itens.map((i) => {
      const q = novaQtd(i);
      const f = i.quantidade > 0 ? q / i.quantidade : 1;
      let fim = i.fimPrevisto;
      if (modo === 'ritmo' && f > 1 && i.inicioPrevisto && i.fimPrevisto && !mensais.has(i.id)) {
        fim = addDias(i.inicioPrevisto, Math.round((diffDias(i.inicioPrevisto, i.fimPrevisto) + 1) * f) - 1);
      }
      if (fim > novoFim) novoFim = fim;
      return { ...i, quantidade: q, fimPrevisto: fim };
    });
    // 2) itens mensais acompanham a extensão do prazo
    const durOrig = diffDias(obra.dataInicio, fimObra) + 1;
    const extra = Math.max(0, diffDias(fimObra, novoFim));
    const final = itens.map((i) => {
      if (!mensais.has(i.id) || extra <= 0) return i;
      const orig = obra.itens.find((x) => x.id === i.id)!;
      const durItem = Math.max(1, diffDias(orig.inicioPrevisto, orig.fimPrevisto) + 1);
      const f = (durItem + extra) / durItem;
      return { ...i, quantidade: orig.quantidade * f, fimPrevisto: addDias(orig.fimPrevisto, extra) };
    });
    const atual = obra.itens.reduce((s, i) => s + valorVenda(i), 0);
    const novo = final.reduce((s, i) => s + valorVenda(i), 0);
    return { itens: final, atual, novo, novoFim, extra, durOrig };
  }, [obra, qtd, mensais, modo]);

  const aplicarFator = () => {
    const f = paraNumero(fator);
    if (!(f > 0)) return;
    setQtd((q) => {
      const n = { ...q };
      for (const i of obra.itens) if (sel.has(i.id)) n[i.id] = String(Math.round(i.quantidade * f * 100) / 100).replace('.', ',');
      return n;
    });
  };

  const criarCenario = () => {
    const nova: Obra = {
      ...obra,
      id: uid(),
      nome: `Cenário aditivo – ${obra.nome}`,
      status: 'planejamento',
      cenarioDe: obra.id,
      valorContrato: obra.valorContrato > 0 ? obra.valorContrato + (sim.novo - sim.atual) : 0,
      dataFim: sim.novoFim,
      itens: sim.itens,
      medicoes: [],
      lancamentos: [],
      apontamentos: [],
      diasRdo: [],
      contrato: obra.contrato ? { ...obra.contrato, parcelas: [] } : undefined,
      observacoes: `Cenário criado em ${fmtData(hojeISO())} a partir de "${obra.nome}" (${modo === 'ritmo' ? 'mantendo o ritmo' : 'mantendo o prazo'}). Acréscimo de ${fmtMoeda(sim.novo - sim.atual)}.`,
      criadoEm: hojeISO(),
    };
    salvarObra(nova);
    setMsg('Cenário criado.');
    navegar(`/obra/${nova.id}`, { state: { aba: 'orcamento' } });
  };

  const dif = sim.novo - sim.atual;
  const mudou = obra.itens.some((i) => novaQtd(i) !== i.quantidade);

  return (
    <div className="card">
      <div className="linha entre">
        <div>
          <h2>Simulador de aditivo</h2>
          <div className="muted peq">Novas quantidades com os preços unitários do contrato: veja o novo valor e o novo prazo antes de negociar.</div>
        </div>
        <button className="btn sec" onClick={() => setAberto((a) => !a)}>
          {aberto ? 'Fechar simulador' : 'Abrir simulador'}
        </button>
      </div>

      {aberto && (
        <>
          <div className="linha" style={{ margin: '.75rem 0', alignItems: 'flex-end' }}>
            <label className="campo" style={{ maxWidth: 130 }}>
              Fator
              <input id="sim-fator" inputMode="decimal" value={fator} onChange={(e) => setFator(e.target.value)} />
            </label>
            <button className="btn sec" onClick={aplicarFator}>
              Aplicar aos itens marcados ({sel.size})
            </button>
            <button className="btn sec" onClick={() => setQtd({})}>
              Voltar às quantidades do contrato
            </button>
            <span className="espaco" />
            <label className="campo" style={{ maxWidth: 260 }}>
              Prazo
              <select id="sim-modo" value={modo} onChange={(e) => setModo(e.target.value as Modo)}>
                <option value="ritmo">Manter o ritmo (prazo aumenta)</option>
                <option value="prazo">Manter o prazo (reforçar equipes)</option>
              </select>
            </label>
          </div>

          <div className="tabela-wrap" style={{ maxHeight: 460 }}>
            <table>
              <thead>
                <tr>
                  <th title="Itens que recebem o fator">Fator</th>
                  <th title="Itens cobrados por mês (administração, locação): acompanham o prazo">Por mês</th>
                  <th>Item</th>
                  <th className="num">Quant. contrato</th>
                  <th className="num">Nova quant.</th>
                  <th className="num">Valor contrato</th>
                  <th className="num">Novo valor</th>
                  <th className="num">Diferença</th>
                  <th>Novo término</th>
                </tr>
              </thead>
              <tbody>
                {obra.itens.map((i, k) => {
                  const s = sim.itens[k];
                  const d = valorVenda(s) - valorVenda(i);
                  return (
                    <tr key={i.id}>
                      <td>
                        <input
                          type="checkbox"
                          style={{ width: 'auto' }}
                          checked={sel.has(i.id)}
                          aria-label={`Aplicar fator em ${i.codigo}`}
                          onChange={(e) => setSel((x) => { const n = new Set(x); if (e.target.checked) n.add(i.id); else n.delete(i.id); return n; })}
                        />
                      </td>
                      <td>
                        <input
                          type="checkbox"
                          style={{ width: 'auto' }}
                          checked={mensais.has(i.id)}
                          aria-label={`${i.codigo} cobrado por mês`}
                          onChange={(e) => setMensais((x) => { const n = new Set(x); if (e.target.checked) n.add(i.id); else n.delete(i.id); return n; })}
                        />
                      </td>
                      <td>
                        <b>{i.codigo}</b> {i.descricao}
                      </td>
                      <td className="num">
                        {fmtNum(i.quantidade)} {i.unidade}
                      </td>
                      <td className="num">
                        {mensais.has(i.id) ? (
                          <span className="muted" title="Calculado pelo novo prazo">{fmtNum(s.quantidade)}</span>
                        ) : (
                          <input
                            id={`sim-q-${i.id}`}
                            inputMode="decimal"
                            style={{ width: 100, textAlign: 'right' }}
                            placeholder={fmtNum(i.quantidade)}
                            value={qtd[i.id] ?? ''}
                            onChange={(e) => setQtd((q) => ({ ...q, [i.id]: e.target.value }))}
                          />
                        )}
                      </td>
                      <td className="num">{fmtMoeda(valorVenda(i))}</td>
                      <td className="num">{fmtMoeda(valorVenda(s))}</td>
                      <td className={`num ${d > 0.5 ? 'neg' : ''}`}>{Math.abs(d) > 0.5 ? fmtMoeda(d) : '—'}</td>
                      <td className="peq">{s.fimPrevisto !== i.fimPrevisto ? <b>{fmtData(s.fimPrevisto)}</b> : fmtData(i.fimPrevisto)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="grade kpis4" style={{ margin: '1rem 0' }}>
            <div className="kpi">
              <div className="rot">Valor atual da planilha</div>
              <div className="val">{fmtMoeda(sim.atual)}</div>
            </div>
            <div className={`kpi ${dif > 0 ? 'atencao' : ''}`}>
              <div className="rot">Novo valor</div>
              <div className="val">{fmtMoeda(sim.novo)}</div>
              <div className="sub">Aditivo de {fmtMoeda(dif)} ({fmtPct(sim.atual ? (dif / sim.atual) * 100 : 0)})</div>
            </div>
            <div className={`kpi ${sim.extra > 0 ? 'atencao' : ''}`}>
              <div className="rot">Novo término</div>
              <div className="val">{fmtData(sim.novoFim)}</div>
              <div className="sub">
                {sim.extra > 0 ? `+${sim.extra} dias (≈ ${fmtNum(sim.extra / 30.4)} meses)` : 'Sem alteração de prazo'}
              </div>
            </div>
            <div className="kpi">
              <div className="rot">Itens por mês</div>
              <div className="val">{mensais.size}</div>
              <div className="sub">acompanham o novo prazo</div>
            </div>
          </div>

          <div className="linha">
            <button className="btn" disabled={!mudou} onClick={criarCenario}>
              Salvar como obra-cenário
            </button>
            <span className="muted peq">Cria uma cópia com as novas quantidades e datas, sem andamento nem lançamentos, fora dos totais da carteira.</span>
            {msg && <span className="peq">{msg}</span>}
          </div>
        </>
      )}
    </div>
  );
}

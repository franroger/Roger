import { useState } from 'react';
import { GRUPO_DA_CATEGORIA, ROTULO_CRITERIO, apropriacaoAtiva, baseDaRegra, baseDoMes, resumoMensal } from '../lib/apropriacao';
import type { AnaliseObra } from '../lib/calc';
import { fmtMoeda, fmtPct } from '../lib/format';
import { ROTULO_CATEGORIA, type Obra } from '../lib/types';
import RegrasInsumo from './RegrasInsumo';

type Props = { obra: Obra; analise: AnaliseObra; atualizar: (fn: (o: Obra) => Obra) => void };

const nomeMes = (m: string) => {
  const [a, mm] = m.split('-');
  return `${['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'][Number(mm) - 1]}/${a.slice(2)}`;
};

/** Custo por etapa com a apropriação automática das despesas sem etapa (rateio pela produção medida). */
export default function ApropriacaoCard({ obra, analise: a, atualizar }: Props) {
  const [ajuda, setAjuda] = useState(false);
  const [detalhe, setDetalhe] = useState(false);
  const auto = apropriacaoAtiva(obra);
  const direto = a.itens.reduce((s, x) => s + x.gastoDireto, 0);
  const meses = detalhe ? resumoMensal(obra, a.data) : [];
  const nome = (id: string) => {
    const i = obra.itens.find((x) => x.id === id);
    return i ? i.codigo : '?';
  };
  const tot = a.itens.reduce(
    (t, x) => ({ medido: t.medido + x.medidoVenda, orcado: t.orcado + x.custoPrevisto, direto: t.direto + x.gastoDireto, rateado: t.rateado + x.gastoRateado }),
    { medido: 0, orcado: 0, direto: 0, rateado: 0 },
  );
  const custoTot = tot.direto + tot.rateado + a.despesasSemEtapa;

  return (
    <div className="card">
      <div className="linha entre">
        <div>
          <h2>Custo por etapa (apropriação)</h2>
          <div className="muted peq">
            Lançado na etapa: <b>{fmtMoeda(direto)}</b> · Rateado pela produção: <b>{fmtMoeda(a.despesasRateadas)}</b>
            {a.despesasSemEtapa > 0 && (
              <>
                {' '}
                · <span className="neg">Sem etapa: {fmtMoeda(a.despesasSemEtapa)}</span>
              </>
            )}
          </div>
        </div>
        <div className="linha">
          <label className="peq linha" style={{ gap: '.3rem' }}>
            Despesas sem etapa:
            <select
              aria-label="Modo de apropriação"
              value={auto ? 'automatica' : 'manual'}
              onChange={(e) => atualizar((o) => ({ ...o, apropriacao: e.target.value as 'automatica' | 'manual' }))}
              style={{ width: 'auto' }}
            >
              <option value="automatica">ratear pela produção medida</option>
              <option value="manual">deixar sem etapa</option>
            </select>
          </label>
          <button className="btn sec mini" onClick={() => setAjuda((x) => !x)}>
            Como funciona
          </button>
        </div>
      </div>

      {ajuda && (
        <div className="aviso" style={{ marginTop: '.5rem' }}>
          <b>A despesa vai para as etapas que produziram no mês em que ela aconteceu</b>, na proporção do valor que cada etapa pode colocar na medição.
          <ol style={{ margin: '.4rem 0 0', paddingLeft: '1.2rem' }}>
            <li>
              Valor medido da etapa no mês = avanço físico do mês (diário de obra ou medição) × valor de venda da etapa.
            </li>
            <li>
              Sem regra de insumo: parte da etapa = despesa × (medido da etapa no mês ÷ medido de todas as etapas do grupo no mês).
              <br />
              Exemplo: R$ 800 de material em março; no mês, o rejunte mediu R$ 3.000 e a junta R$ 1.000 → R$ 600 para o rejunte e R$ 200 para a junta.
            </li>
            <li>
              <b>Grupos:</b> material, mão de obra, terceirizados e outros vão para os <b>serviços de execução</b>; equipamento/andaime, administrativo e
              impostos vão para a <b>administração local</b> (itens 1.x).
            </li>
            <li>
              Mês sem produção medida: usa o <b>acumulado medido até o mês</b>. Nada medido ainda: usa o <b>previsto no cronograma</b> do mês.
            </li>
            <li>
              <b>Insumos por etapa:</b> quando a descrição da despesa casa com um insumo da tabela de composições (rejunte, hidrofugante, silicone,
              aluguel de balancim…), ela vai <b>só para as etapas que consomem aquele insumo</b>. Tudo o que foi comprado do insumo até hoje é dividido pelo
              consumo acumulado: quantidade executada de cada etapa × consumo por unidade (ex.: rejunte 0,8 kg/m²). A cada nova compra ou nova produção a
              divisão é refeita. Antes de qualquer execução, vale o consumo orçado. Insumo de uma etapa só vai inteiro para ela.
            </li>
            <li>
              Despesa com etapa escolhida (na planilha ou na lista abaixo) <b>não é rateada</b>: vai inteira para aquela etapa.
            </li>
          </ol>
          O resultado da etapa (medido − custo) mostra onde a obra ganha ou perde dinheiro. Ele fica tão bom quanto o diário: produção lançada com atraso
          joga a despesa do mês para as etapas erradas.
        </div>
      )}

      <div className="tabela-wrap" style={{ marginTop: '.5rem' }}>
        <table>
          <thead>
            <tr>
              <th>Etapa</th>
              <th className="num">% físico</th>
              <th className="num" title="Avanço físico × valor de venda: o que já pode entrar na medição">Medido (venda)</th>
              <th className="num">Custo orçado</th>
              <th className="num">Lançado na etapa</th>
              <th className="num">Rateado</th>
              <th className="num">Custo total</th>
              <th className="num" title="Custo total ÷ custo orçado">% gasto</th>
              <th className="num" title="Medido − custo total">Resultado</th>
            </tr>
          </thead>
          <tbody>
            {a.itens
              .filter((x) => x.custoPrevisto > 0 || x.gasto > 0 || x.valorVenda > 0)
              .map((x) => {
                const pg = x.custoPrevisto ? (x.gasto / x.custoPrevisto) * 100 : 0;
                const res = x.medidoVenda - x.gasto;
                return (
                  <tr key={x.item.id}>
                    <td>
                      <b>{x.item.codigo}</b> {x.item.descricao}
                    </td>
                    <td className="num">{fmtPct(x.executado, 0)}</td>
                    <td className="num">{fmtMoeda(x.medidoVenda)}</td>
                    <td className="num">{fmtMoeda(x.custoPrevisto)}</td>
                    <td className="num">{x.gastoDireto ? fmtMoeda(x.gastoDireto) : '—'}</td>
                    <td className="num">{x.gastoRateado ? fmtMoeda(x.gastoRateado) : '—'}</td>
                    <td className="num">{fmtMoeda(x.gasto)}</td>
                    <td className={`num ${x.custoPrevisto && pg > x.executado + 10 ? 'neg' : ''}`}>{x.custoPrevisto ? fmtPct(pg, 0) : '—'}</td>
                    <td className={`num ${x.gasto || x.medidoVenda ? (res < 0 ? 'neg' : 'pos') : ''}`}>{x.gasto || x.medidoVenda ? fmtMoeda(res) : '—'}</td>
                  </tr>
                );
              })}
            {a.despesasSemEtapa > 0 && (
              <tr>
                <td className="muted">Despesas sem etapa (sem base para ratear)</td>
                <td colSpan={5}></td>
                <td className="num">{fmtMoeda(a.despesasSemEtapa)}</td>
                <td colSpan={2}></td>
              </tr>
            )}
            <tr style={{ fontWeight: 600 }}>
              <td>Total</td>
              <td className="num">{fmtPct(a.executado, 0)}</td>
              <td className="num">{fmtMoeda(tot.medido)}</td>
              <td className="num">{fmtMoeda(tot.orcado)}</td>
              <td className="num">{fmtMoeda(tot.direto)}</td>
              <td className="num">{fmtMoeda(tot.rateado)}</td>
              <td className="num">{fmtMoeda(custoTot)}</td>
              <td className="num">{tot.orcado ? fmtPct((custoTot / tot.orcado) * 100, 0) : '—'}</td>
              <td className={`num ${tot.medido - custoTot < 0 ? 'neg' : 'pos'}`}>{fmtMoeda(tot.medido - custoTot)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div className="muted peq" style={{ marginTop: '.4rem' }}>
        Em vermelho no “% gasto”: etapas em que o custo já passa do % executado em mais de 10 pontos. Resultado negativo: a etapa custou mais do que já
        pode ser medido.
      </div>

      {auto && <RegrasInsumo obra={obra} data={a.data} atualizar={atualizar} />}

      {auto && a.despesasRateadas > 0 && (
        <div style={{ marginTop: '.6rem' }}>
          <button className="btn sec mini" onClick={() => setDetalhe((x) => !x)}>
            {detalhe ? 'Esconder' : 'Ver'} o rateio mês a mês
          </button>
          {detalhe && (
            <div className="tabela-wrap" style={{ marginTop: '.4rem' }}>
              <table>
                <thead>
                  <tr>
                    <th>Mês</th>
                    <th>Insumo / grupo</th>
                    <th className="num">Despesas sem etapa</th>
                    <th>Base usada</th>
                    <th>Para onde foi (maiores partes)</th>
                  </tr>
                </thead>
                <tbody>
                  {meses.map((m) => {
                    const b = m.regra ? baseDaRegra(obra, m.regra, a.data) : baseDoMes(obra, m.mes, m.grupo);
                    const tb = [...b.pesos.values()].reduce((s, v) => s + v, 0);
                    const maiores = [...b.pesos.entries()].sort((x, y) => y[1] - x[1]).slice(0, 4);
                    return (
                      <tr key={`${m.mes}${m.regra?.id ?? m.grupo}${m.criterio}`}>
                        <td>{nomeMes(m.mes)}</td>
                        <td className="peq">{m.regra ? <b>{m.regra.nome || m.regra.insumo}</b> : m.grupo === 'execucao' ? 'Execução (sem regra)' : 'Administração'}</td>
                        <td className="num">
                          {fmtMoeda(m.valor)} <span className="muted peq">({m.qtd})</span>
                        </td>
                        <td className="peq">{ROTULO_CRITERIO[m.criterio]}</td>
                        <td className="peq">
                          {maiores.map(([id, v]) => `${nome(id)} ${fmtPct((v / tb) * 100, 0)}`).join(' · ')}
                          {b.pesos.size > maiores.length && ` · +${b.pesos.size - maiores.length}`}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <div className="muted peq" style={{ marginTop: '.3rem' }}>
                Grupos por categoria:{' '}
                {Object.entries(GRUPO_DA_CATEGORIA)
                  .map(([c, g]) => `${ROTULO_CATEGORIA[c] ?? c} → ${g === 'execucao' ? 'execução' : 'administração'}`)
                  .join(' · ')}
                .
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

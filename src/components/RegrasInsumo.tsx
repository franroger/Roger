import { useState } from 'react';
import { despesasSemRegra, indicesInsumo, regrasSugeridas } from '../lib/apropriacao';
import { fmtMoeda, fmtNum, uid } from '../lib/format';
import { ehAdministracao } from '../lib/producao';
import type { Obra, RegraInsumo } from '../lib/types';
import { BotaoConfirmar } from './ui';

type Props = { obra: Obra; data: string; atualizar: (fn: (o: Obra) => Obra) => void };

/** Regras de insumo: cada material só é rateado entre as etapas que o consomem, pelo consumo da composição. */
export default function RegrasInsumo({ obra, data, atualizar }: Props) {
  const regras = obra.regrasInsumo ?? [];
  const [aberto, setAberto] = useState(regras.length === 0);
  const sugeridas = regrasSugeridas(obra);
  const semRegra = despesasSemRegra(obra, data);
  const etapasExec = obra.itens.filter((i) => !ehAdministracao(i) && i.quantidade > 0);
  const item = (id: string) => obra.itens.find((i) => i.id === id);
  const indices = new Map(indicesInsumo(obra, data).map((x) => [x.regra.id, x]));
  const n = (v: number, d = 2) => fmtNum(Number(v.toFixed(d)));

  const mudar = (id: string, fn: (r: RegraInsumo) => RegraInsumo) =>
    atualizar((o) => ({ ...o, regrasInsumo: (o.regrasInsumo ?? []).map((r) => (r.id === id ? fn(r) : r)) }));
  const adicionar = (novas: RegraInsumo[]) => atualizar((o) => ({ ...o, regrasInsumo: [...(o.regrasInsumo ?? []), ...novas] }));

  return (
    <div style={{ marginTop: '.8rem', borderTop: '1px solid var(--line)', paddingTop: '.6rem' }}>
      <div className="linha entre">
        <div>
          <b>Insumos por etapa (composições)</b>{' '}
          <span className="muted peq">
            {regras.length} regra(s){semRegra.length > 0 && <span className="neg"> · {semRegra.length} material(is) sem regra</span>}
          </span>
          <div className="muted peq">
            O material só vai para as etapas que o consomem, na proporção do consumo: quantidade executada no mês × consumo por unidade.
          </div>
        </div>
        <div className="linha">
          {sugeridas.length > 0 && (
            <button className="btn mini" onClick={() => (adicionar(sugeridas), setAberto(true))}>
              {regras.length ? `Adicionar ${sugeridas.length} sugerida(s)` : `Criar ${sugeridas.length} regras pelas composições`}
            </button>
          )}
          <button className="btn sec mini" onClick={() => setAberto((x) => !x)}>
            {aberto ? 'Esconder' : 'Ver e editar'}
          </button>
        </div>
      </div>

      {aberto && (
        <>
          {semRegra.length > 0 && (
            <div className="aviso" style={{ marginTop: '.5rem' }}>
              <b>Materiais sem regra</b> — estes vão para o rateio geral entre todos os serviços de execução. Crie a regra e escolha as etapas que consomem:
              <div className="linha" style={{ marginTop: '.3rem', flexWrap: 'wrap' }}>
                {semRegra.slice(0, 12).map((g) => (
                  <button
                    key={g.palavra}
                    className="btn sec mini"
                    title={`Ex.: ${g.exemplo}`}
                    onClick={() => adicionar([{ id: uid(), nome: g.palavra.charAt(0).toUpperCase() + g.palavra.slice(1), insumo: g.palavra, etapas: [] }])}
                  >
                    + {g.palavra} ({fmtMoeda(g.valor)})
                  </button>
                ))}
              </div>
            </div>
          )}
          {regras.length === 0 ? (
            <div className="muted peq" style={{ marginTop: '.5rem' }}>
              Nenhuma regra ainda. {sugeridas.length ? 'Use o botão acima para criar a partir das composições de referência.' : 'Nenhuma etapa desta obra foi reconhecida nas composições de referência; crie as regras à mão.'}
            </div>
          ) : (
            <div className="tabela-wrap" style={{ marginTop: '.5rem' }}>
              <table>
                <thead>
                  <tr>
                    <th>Insumo</th>
                    <th title="Separe por vírgula; termine com * para aceitar o começo da palavra">Palavras na descrição da despesa (separe por vírgula)</th>
                    <th>Etapas que consomem (consumo por unidade da etapa)</th>
                    <th title="Comprado do insumo até hoje × quantidade executada das etapas">Real até hoje</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {regras.map((r) => (
                    <tr key={r.id}>
                      <td style={{ minWidth: 130 }}>
                        <input value={r.nome ?? ''} placeholder="Nome" onChange={(e) => mudar(r.id, (x) => ({ ...x, nome: e.target.value }))} aria-label="Nome do insumo" />
                        <input
                          value={r.unidade ?? ''}
                          placeholder="unid."
                          style={{ width: 70, marginTop: '.2rem' }}
                          onChange={(e) => mudar(r.id, (x) => ({ ...x, unidade: e.target.value }))}
                          aria-label="Unidade de consumo"
                        />
                      </td>
                      <td style={{ minWidth: 180 }}>
                        <input value={r.insumo} onChange={(e) => mudar(r.id, (x) => ({ ...x, insumo: e.target.value }))} aria-label="Palavras" />
                      </td>
                      <td>
                        {!r.etapas.length && <div className="neg peq">Escolha ao menos uma etapa — sem etapa a regra não vale.</div>}
                        {r.etapas.map((id) => {
                          const i = item(id);
                          const coef = r.coeficientes?.[id];
                          return (
                            <div key={id} className="linha peq" style={{ gap: '.3rem', marginBottom: '.15rem' }}>
                              <span style={{ flex: 1 }}>
                                <b>{i?.codigo ?? '?'}</b> {i?.descricao.slice(0, 48) ?? '(etapa excluída)'}
                              </span>
                              <input
                                inputMode="decimal"
                                style={{ width: 70 }}
                                value={coef ?? ''}
                                placeholder="consumo"
                                title="Consumo do insumo por unidade da etapa. Vazio em todas = rateio pelo valor produzido."
                                onChange={(e) => {
                                  const v = Number(e.target.value.replace(',', '.'));
                                  mudar(r.id, (x) => ({ ...x, coeficientes: { ...(x.coeficientes ?? {}), [id]: Number.isFinite(v) && v > 0 ? v : 0 } }));
                                }}
                                aria-label={`Consumo em ${i?.codigo}`}
                              />
                              <span className="muted">
                                {r.unidade || '?'}/{i?.unidade ?? ''}
                              </span>
                              <button
                                className="btn sec mini"
                                title="Tirar esta etapa"
                                onClick={() =>
                                  mudar(r.id, (x) => {
                                    const c = { ...(x.coeficientes ?? {}) };
                                    delete c[id];
                                    return { ...x, etapas: x.etapas.filter((y) => y !== id), coeficientes: c };
                                  })
                                }
                              >
                                ✕
                              </button>
                            </div>
                          );
                        })}
                        <select
                          value=""
                          onChange={(e) => {
                            const id = e.target.value;
                            if (!id) return;
                            mudar(r.id, (x) => {
                              const cs = Object.values(x.coeficientes ?? {}).filter((v) => v > 0);
                              const coefs = cs.length ? { ...(x.coeficientes ?? {}), [id]: cs.reduce((s, v) => s + v, 0) / cs.length } : x.coeficientes;
                              return { ...x, etapas: [...x.etapas, id], coeficientes: coefs };
                            });
                          }}
                          style={{ maxWidth: 320, marginTop: '.2rem' }}
                          aria-label="Adicionar etapa"
                        >
                          <option value="">+ etapa que consome este insumo…</option>
                          {etapasExec
                            .filter((i) => !r.etapas.includes(i.id))
                            .map((i) => (
                              <option key={i.id} value={i.id}>
                                {i.codigo} {i.descricao}
                              </option>
                            ))}
                        </select>
                      </td>
                      <td className="peq" style={{ minWidth: 190 }}>
                        {(() => {
                          const ix = indices.get(r.id);
                          if (!ix || !ix.lancamentos) return <span className="muted">Nenhuma compra lançada.</span>;
                          const unica = ix.etapas.length === 1 ? ix.etapas[0] : undefined;
                          const un = r.unidade || ix.etapas[0]?.item.unidade ? `${r.unidade || '?'}/${ix.etapas[0]?.item.unidade ?? ''}` : '';
                          return (
                            <>
                              <div>
                                Comprado: <b>{fmtMoeda(ix.valorComprado)}</b> ({ix.lancamentos} lanç.)
                                {ix.qtdComprada > 0 && (
                                  <>
                                    {' '}
                                    · {n(ix.qtdComprada)} {r.unidade}
                                  </>
                                )}
                              </div>
                              <div>
                                Executado: {ix.etapas.map((e) => `${e.item.codigo} ${n(e.executado, 1)} ${e.item.unidade}`).join(' · ')}
                              </div>
                              {ix.indiceReal !== undefined ? (
                                <div>
                                  Índice real: <b>{n(ix.indiceReal, 3)}</b> {un}
                                  {ix.fatorReal !== undefined && (
                                    <span className={ix.fatorReal > 1.1 ? 'neg' : ix.fatorReal < 0.9 ? 'pos' : ''}>
                                      {' '}
                                      ({ix.fatorReal >= 1 ? '+' : ''}
                                      {n((ix.fatorReal - 1) * 100, 0)}% da referência)
                                    </span>
                                  )}
                                  {unica && (
                                    <button
                                      className="btn sec mini"
                                      style={{ marginLeft: '.3rem' }}
                                      title="Passa a usar o índice real como consumo desta etapa"
                                      onClick={() => mudar(r.id, (x) => ({ ...x, coeficientes: { ...(x.coeficientes ?? {}), [unica.item.id]: Number(ix.indiceReal!.toFixed(4)) } }))}
                                    >
                                      usar
                                    </button>
                                  )}
                                </div>
                              ) : ix.fatorReal !== undefined ? (
                                <div>
                                  Comprado ÷ consumo de referência: <b className={ix.fatorReal > 1.1 ? 'neg' : ''}>{n(ix.fatorReal, 2)}×</b>
                                </div>
                              ) : ix.comQuantidade === 0 ? (
                                <div className="muted">Sem quantidade na planilha de custos: informe Quantidade e Unidade para calcular o índice.</div>
                              ) : (
                                <div className="muted">Índice sai quando houver produção executada.</div>
                              )}
                              {ix.custoPorUnidade !== undefined && (
                                <div className="muted">
                                  {fmtMoeda(ix.custoPorUnidade)} por {ix.etapas[0]?.item.unidade} executado
                                </div>
                              )}
                            </>
                          );
                        })()}
                      </td>
                      <td>
                        <BotaoConfirmar className="btn perigo mini" confirmar="Excluir?" aoConfirmar={() => atualizar((o) => ({ ...o, regrasInsumo: (o.regrasInsumo ?? []).filter((x) => x.id !== r.id) }))}>
                          ✕
                        </BotaoConfirmar>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="muted peq" style={{ marginTop: '.4rem' }}>
            Os consumos sugeridos são médias de composições de referência (ordem de grandeza SINAPI/TCPO), por exemplo: chapisco 2,0 kg de cimento/m², emboço
            1:2:8 4,0 kg/m², alvenaria 2,2 kg/m², contrapiso 12 kg/m²; rejunte de cerâmica 10×10 0,8 kg/m²; argamassa colante 5 kg/m²; mastique 0,08 L/m de
            junta; equipamento locado (bomba, vibrador, betoneira, andaime) em horas ou m² de uso por unidade do serviço. Ajuste aos traços e espessuras da
            sua obra — o que importa para o rateio é a proporção entre as etapas. Consumo vazio em todas as etapas = rateio pelo valor produzido.
          </div>
        </>
      )}
    </div>
  );
}

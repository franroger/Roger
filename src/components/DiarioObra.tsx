import { useMemo, useState, type CSSProperties } from 'react';
import { executadoItem } from '../lib/calc';
import { fmtData, fmtNum, fmtPct, hojeISO, uid } from '../lib/format';
import { baixarRdoDaObra, importarDiario, importarDias, lerRdo, paraNumero } from '../lib/importar';
import {
  FASES_PADRAO,
  apontamentoDeTrecho,
  avancoLocalFase,
  chavePano,
  ehFachada,
  fasesDoItem,
  lerPrumadas,
  locaisDoItem,
  locaisPadrao,
  pavimentosDeCima,
  qtdDosPanos,
  quantidadeDoApontamento,
  fracaoPrumada,
  fracaoPavimento,
  niveis,
  ehPlatibanda,
  vaiNoMapa,
  ehAdministracao,
  estadoPanos,
  panoExiste,
  panosExistentes,
  PESO_EXECUCAO,
  type EstadoPano,
  quantidadeExecutada,
  quantidadePorLocal,
} from '../lib/producao';
import { ROTULO_CONDICAO, type Apontamento, type Fase, type ItemOrcamento, type Local, type Obra } from '../lib/types';
import Importador from './Importador';
import ServicosPorPercentual from './ServicosPorPercentual';
import ImportarMaisControle from './ImportarMaisControle';
import { BotaoConfirmar } from './ui';

type Props = { obra: Obra; atualizar: (fn: (o: Obra) => Obra) => void };

function Num({ id, valor, aoMudar, largura = 90 }: { id: string; valor: number; aoMudar: (n: number) => void; largura?: number }) {
  const [txt, setTxt] = useState<string | null>(null);
  return (
    <input
      id={id}
      inputMode="decimal"
      style={{ width: largura, textAlign: 'right' }}
      value={txt ?? (valor ? fmtNum(valor) : '')}
      onFocus={() => setTxt(valor ? String(valor).replace('.', ',') : '')}
      onChange={(e) => setTxt(e.target.value)}
      onBlur={() => {
        if (txt !== null) aoMudar(paraNumero(txt));
        setTxt(null);
      }}
    />
  );
}

/** Cor da célula do quadro de avanço (0% claro → 100% cor da marca). */
const corAvanco = (p: number) => (p >= 99.95 ? 'var(--brand)' : p <= 0 ? '#eef1f4' : `color-mix(in srgb, var(--brand) ${Math.round(15 + p * 0.55)}%, #ffffff)`);

export default function DiarioObra({ obra, atualizar }: Props) {
  const locais = obra.locais ?? [];
  const apontamentos = obra.apontamentos ?? [];
  const hoje = hojeISO();

  const setLocais = (fn: (l: Local[]) => Local[]) => atualizar((o) => ({ ...o, locais: fn(o.locais ?? []) }));
  const setItem = (id: string, patch: Partial<ItemOrcamento>) => atualizar((o) => ({ ...o, itens: o.itens.map((x) => (x.id === id ? { ...x, ...patch } : x)) }));
  const addApontamentos = (novos: Apontamento[]) => atualizar((o) => ({ ...o, apontamentos: [...(o.apontamentos ?? []), ...novos] }));

  const [editandoFases, setEditandoFases] = useState<string | null>(null);
  const [editandoPanos, setEditandoPanos] = useState<string | null>(null);
  const [ajudaLocais, setAjudaLocais] = useState(false);

  // ---------- Quadro por local e fase ----------
  const [itemQuadro, setItemQuadro] = useState('');
  /** Etapas com quantidade prevista: item zerado na planilha não aparece no diário. */
  const itensAtivos = obra.itens.filter((i) => i.quantidade > 0);
  const itemQ = itensAtivos.find((i) => i.id === itemQuadro) ?? itensAtivos.find((i) => (i.locais ?? []).length || (i.fases ?? []).length) ?? itensAtivos[0];

  // ---------- Formulário de lançamento (várias etapas no mesmo registro) ----------
  const vazioF = { de: '', ate: hoje, localId: '', prumada: '', pavDe: '', pavAte: '', execucao: false, equipe: '', obs: '' };
  const [f, setF] = useState(vazioF);
  const [etapasF, setEtapasF] = useState<string[]>([]); // ids das etapas marcadas, na ordem
  const [porEtapa, setPorEtapa] = useState<Record<string, { fase: string; quantidade: string; percentual: string }>>({});
  const [msgF, setMsgF] = useState('');
  const localF = locais.find((l) => l.id === f.localId);
  /** Etapas que podem ser lançadas no local escolhido (todas, se nenhum local). */
  const etapasDoLocal = itensAtivos.filter((i) => !localF || (i.locais ?? []).includes(localF.id));
  const campoEtapa = (id: string) => porEtapa[id] ?? { fase: '', quantidade: '', percentual: '' };
  const mudarEtapa = (id: string, patch: Partial<{ fase: string; quantidade: string; percentual: string }>) =>
    setPorEtapa((x) => ({ ...x, [id]: { ...campoEtapa(id), ...patch } }));
  const alternarEtapa = (id: string, marcar: boolean) => setEtapasF((l) => (marcar ? (l.includes(id) ? l : [...l, id]) : l.filter((x) => x !== id)));

  const lancar = () => {
    const itensSel = etapasF.map((id) => obra.itens.find((i) => i.id === id)).filter((i): i is ItemOrcamento => !!i);
    if (!itensSel.length) return setMsgF('Marque pelo menos uma etapa.');
    if (f.de && f.de > f.ate) return setMsgF('O início do período não pode ser depois do fim.');
    const temTrecho = !!(localF && ehFachada(localF) && f.prumada && (f.pavDe || f.pavAte));
    const novos: Apontamento[] = [];
    const feitos: string[] = [];
    const problemas: string[] = [];
    let atual: Obra = obra;
    for (const it of itensSel) {
      const c = campoEtapa(it.id);
      const fasesIt = fasesDoItem(it).filter((x) => x.nome);
      const base = {
        data: f.ate,
        dataInicio: f.de && f.de < f.ate ? f.de : undefined,
        equipe: f.equipe || undefined,
        observacao: f.obs || undefined,
        fase: c.fase || undefined,
      };
      if (fasesIt.length && !c.fase && (c.quantidade.trim() || c.percentual.trim())) {
        problemas.push(`${it.codigo}: escolha a fase`);
        continue;
      }
      if (c.quantidade.trim()) {
        const q = paraNumero(c.quantidade);
        if (!(q > 0)) {
          problemas.push(`${it.codigo}: quantidade inválida`);
          continue;
        }
        novos.push({ id: uid(), itemId: it.id, localId: localF?.id, quantidade: q, ...base });
        feitos.push(`${it.codigo}: ${fmtNum(q)} ${it.unidade}`);
      } else if (c.percentual.trim()) {
        const pct = Math.min(100, Math.max(0, paraNumero(c.percentual)));
        novos.push({ id: uid(), itemId: it.id, localId: localF?.id, quantidade: 0, percentual: pct, ...base });
        feitos.push(`${it.codigo}: ${fmtPct(pct, 0)}`);
      } else if (temTrecho) {
        const r = apontamentoDeTrecho(atual, it, localF!, f.ate, lerPrumadas(f.prumada), Number(f.pavDe || f.pavAte), Number(f.pavAte || f.pavDe), {
          ...base,
          situacao: f.execucao ? 'execucao' : undefined,
        });
        if (!r.apontamento) {
          problemas.push(`${it.codigo}: ${r.repetidos ? 'panos já registrados' : 'trecho fora da fachada'}`);
          continue;
        }
        const ap = { ...r.apontamento, dataInicio: base.dataInicio };
        novos.push(ap);
        atual = { ...atual, apontamentos: [...(atual.apontamentos ?? []), ap] };
        feitos.push(`${it.codigo}: ${ap.panos!.length} pano(s)${f.execucao ? ' em execução' : ''}`);
      } else {
        problemas.push(`${it.codigo}: sem quantidade, % ou trecho`);
      }
    }
    if (novos.length) addApontamentos(novos);
    const periodo = f.de && f.de < f.ate ? `de ${fmtData(f.de)} a ${fmtData(f.ate)}` : `em ${fmtData(f.ate)}`;
    setMsgF(
      [novos.length ? `Registrado ${periodo}${localF ? ` (${localF.nome})` : ''}: ${feitos.join(' · ')}.` : '', problemas.length ? `Não registrado: ${problemas.join('; ')}.` : '']
        .filter(Boolean)
        .join(' '),
    );
    if (novos.length) {
      setPorEtapa({});
      setF((x) => ({ ...x, prumada: '', pavDe: '', pavAte: '', obs: '' }));
    }
  };

  /** Clique numa célula do quadro: prepara o formulário para aquele local e fase. */
  const prepararLancamento = (item: ItemOrcamento, localId: string | undefined, fase: string) => {
    setF((x) => ({ ...x, localId: localId ?? '', prumada: '', pavDe: '', pavAte: '' }));
    setEtapasF([item.id]);
    setPorEtapa({ [item.id]: { fase, quantidade: '', percentual: '' } });
    setMsgF('');
    document.getElementById('form-producao')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const historico = [...apontamentos].sort((a, b) => (a.data < b.data ? 1 : -1));

  if (!obra.itens.length) return <div className="card vazio">Cadastre a planilha orçamentária antes de usar o diário de obra.</div>;

  return (
    <>
      <div className="card">
        <h2>Como funciona</h2>
        <ol className="peq" style={{ margin: 0, paddingLeft: '1.2rem' }}>
          <li>
            Cadastre os <b>locais</b>: <b>fachadas</b> (divididas em panos: prumada do balancim × pavimento) ou <b>áreas/ambientes</b> (laje, rampa, guarita,
            banheiro, reservatório…).
          </li>
          <li>
            Ligue cada etapa aos seus locais e, se quiser, divida-a em <b>fases</b> com peso (ex.: impermeabilização = regularização, primer, manta, teste,
            proteção).
          </li>
          <li>
            No dia a dia, informe o que avançou: a <b>quantidade</b> feita, o <b>% concluído</b> do serviço naquele local, ou, em fachada, o <b>trecho</b>{' '}
            (prumada e pavimentos). O aplicativo calcula o avanço da etapa.
          </li>
        </ol>
      </div>

      <ImportarMaisControle obra={obra} atualizar={atualizar} />

      {/* ---------------- LOCAIS ---------------- */}
      <div className="card">
        <div className="linha entre">
          <h2>Locais da obra</h2>
          <div className="linha">
            <button className="btn sec mini" onClick={() => setAjudaLocais((x) => !x)}>
              {ajudaLocais ? 'Fechar ajuda' : 'Como preencher'}
            </button>
            {!locais.some(ehFachada) && (
              <button className="btn sec" onClick={() => setLocais((l) => [...l, ...locaisPadrao(10, 1000)])}>
                + 4 fachadas padrão
              </button>
            )}
            <button className="btn sec" onClick={() => setLocais((l) => [...l, { id: uid(), nome: `Área ${l.length + 1}`, tipo: 'area', area: 0, pavimentos: 1, prumadas: 1 }])}>
              + Área / ambiente
            </button>
            <button className="btn sec" onClick={() => setLocais((l) => [...l, { id: uid(), nome: `Fachada ${l.filter(ehFachada).length + 1}`, tipo: 'fachada', area: 0, pavimentos: 10, prumadas: 4 }])}>
              + Fachada
            </button>
          </div>
        </div>
        {ajudaLocais && (
          <div className="ajuda-colunas">
            <div>
              <b>Nome</b> — como a equipe chama o local no RDO: “Bloco A”, “Fachada frente”, “Laje G1”, “Guarita”. O comentário do RDO precisa usar esse nome.
            </div>
            <div>
              <b>Tipo</b> — <b>Fachada</b> quando o serviço é feito por balancim/andaime, prumada por prumada (tem mapa de panos). <b>Área / ambiente</b> para
              laje, cobertura, reservatório, guarita, banheiro (sem mapa; lança-se quantidade ou %).
            </div>
            <div>
              <b>Área / extensão</b> — o tamanho do local na unidade das etapas (m² de fachada, m² de laje). Serve para dividir a quantidade de cada etapa entre os
              locais: uma fachada com o dobro da área recebe o dobro da quantidade. Para um ambiente cobrado por verba, pode ficar 1.
            </div>
            <div>
              <b>Pavimentos</b> — o número <b>máximo</b> de andares da fachada (as linhas do mapa). Colunas mais baixas são ajustadas no mapa, em “Editar formato”.
            </div>
            <div>
              <b>Prumadas</b> — quantas colunas de panos a fachada tem (as colunas do mapa, P1, P2…), na numeração combinada com a equipe.
            </div>
            <div>
              <b>Panos</b> — cada coluna × pavimento é um pano. Por padrão todos têm o mesmo tamanho. Em <b>Tamanhos dos panos</b> você digita a largura de cada
              coluna (qualquer medida, ex.: 3,75 m), a altura de cada pavimento e a platibanda. Fachadas com menos pavimentos ou sem platibanda: deixe o número
              máximo de pavimentos e, no mapa, use <b>Editar formato da fachada</b> para apagar os panos que não existem.
            </div>
          </div>
        )}
        {locais.length === 0 ? (
          <div className="muted">Nenhum local cadastrado. Sem locais, a produção é lançada sobre a etapa inteira.</div>
        ) : (
          <div className="tabela-wrap">
            <table>
              <thead>
                <tr>
                  <th>Nome</th>
                  <th>Tipo</th>
                  <th className="num" title="Tamanho do local na unidade das etapas (m²)">Área / extensão</th>
                  <th className="num" title="Número máximo de andares (linhas do mapa)">Pavimentos (máx.)</th>
                  <th className="num" title="Colunas de panos (colunas do mapa)">Colunas (prumadas)</th>
                  <th>Panos</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {locais.map((l) => {
                  const mudar = (p: Partial<Local>) => setLocais((ls) => ls.map((x) => (x.id === l.id ? { ...x, ...p } : x)));
                  const fach = ehFachada(l);
                  const panos = panosExistentes(l);
                  return (
                    <tr key={l.id}>
                      <td>
                        <input id={`loc-nome-${l.id}`} value={l.nome} onChange={(e) => mudar({ nome: e.target.value })} />
                      </td>
                      <td>
                        <select id={`loc-tipo-${l.id}`} value={fach ? 'fachada' : 'area'} onChange={(e) => mudar({ tipo: e.target.value as Local['tipo'] })}>
                          <option value="fachada">Fachada</option>
                          <option value="area">Área / ambiente</option>
                        </select>
                      </td>
                      <td className="num">
                        <Num id={`loc-area-${l.id}`} valor={l.area} aoMudar={(n) => mudar({ area: n })} />
                      </td>
                      <td className="num">
                        {fach ? <Num id={`loc-pav-${l.id}`} largura={60} valor={l.pavimentos} aoMudar={(n) => mudar({ pavimentos: Math.max(1, Math.round(n)) })} /> : <span className="muted">—</span>}
                      </td>
                      <td className="num">
                        {fach ? <Num id={`loc-pru-${l.id}`} largura={60} valor={l.prumadas} aoMudar={(n) => mudar({ prumadas: Math.max(1, Math.round(n)) })} /> : <span className="muted">—</span>}
                      </td>
                      <td>
                        {fach ? (
                          <>
                            <div className="peq">
                              {panos} panos{(l.platibanda ?? 0) > 0 ? ` (com platibanda de ${fmtNum(l.platibanda!)} m)` : ''} ·{' '}
                              {l.larguras?.length || l.alturas?.length ? 'tamanhos próprios' : `iguais (${fmtNum(l.area / panos)} cada)`}
                            </div>
                            <button className="btn sec mini" onClick={() => setEditandoPanos(editandoPanos === l.id ? null : l.id)}>
                              {editandoPanos === l.id ? 'Fechar' : 'Tamanhos dos panos'}
                            </button>
                          </>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td>
                        <BotaoConfirmar className="btn perigo mini" confirmar="Excluir?" aoConfirmar={() => setLocais((ls) => ls.filter((x) => x.id !== l.id))} title="Excluir local">
                          ✕
                        </BotaoConfirmar>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {editandoPanos && locais.some((l) => l.id === editandoPanos) && (
          <EditorPanos
            key={editandoPanos}
            local={locais.find((l) => l.id === editandoPanos)!}
            aoSalvar={(patch) => {
              setLocais((ls) => ls.map((x) => (x.id === editandoPanos ? { ...x, ...patch } : x)));
              setEditandoPanos(null);
            }}
            aoCancelar={() => setEditandoPanos(null)}
          />
        )}
        <div className="muted peq" style={{ marginTop: '.4rem' }}>
          A área serve para dividir a quantidade de cada etapa entre os locais (ex.: laje G1 com 1.200 m² e G2 com 900 m²). Para um ambiente medido por verba (ex.:
          guarita), a área pode ficar 1.
        </div>
      </div>

      {/* ---------------- ETAPAS: LOCAIS E FASES ---------------- */}
      <div className="card">
        <h2>Etapas: onde são executadas e em que fases</h2>
        <div className="muted peq">Marque os locais de cada etapa e defina as fases (opcional). Sem fases, a etapa avança como um serviço único.</div>
        <div className="tabela-wrap">
          <table>
            <thead>
              <tr>
                <th>Etapa</th>
                {locais.map((l) => (
                  <th key={l.id} className="num">
                    {l.nome}
                  </th>
                ))}
                <th>Fases</th>
                <th className="num">Avanço (diário)</th>
              </tr>
            </thead>
            <tbody>
              {itensAtivos.map((i) => {
                const qpl = quantidadePorLocal(obra, i);
                const exec = quantidadeExecutada(obra, i.id, hoje);
                const fases = (i.fases ?? []).filter((x) => x.nome);
                return (
                  <tr key={i.id}>
                    <td>
                      <b>{i.codigo}</b> {i.descricao}
                      <div className="peq muted">
                        {fmtNum(i.quantidade)} {i.unidade}
                      </div>
                    </td>
                    {locais.map((l) => {
                      const marcado = (i.locais ?? []).includes(l.id);
                      return (
                        <td key={l.id} className="num">
                          <input
                            type="checkbox"
                            style={{ width: 'auto' }}
                            checked={marcado}
                            aria-label={`${i.descricao} em ${l.nome}`}
                            onChange={(e) => setItem(i.id, { locais: e.target.checked ? [...(i.locais ?? []), l.id] : (i.locais ?? []).filter((y) => y !== l.id) })}
                          />
                          {marcado && (
                            <div className="peq muted">
                              {fmtNum(qpl.get(l.id) ?? 0)} {i.unidade}
                            </div>
                          )}
                        </td>
                      );
                    })}
                    <td className="peq" style={{ minWidth: 170 }}>
                      {fases.length ? fases.map((x) => `${x.nome} ${x.peso}%`).join(' · ') : <span className="muted">Serviço único</span>}
                      <div>
                        <button className="btn sec mini" style={{ marginTop: 4 }} onClick={() => setEditandoFases(editandoFases === i.id ? null : i.id)}>
                          {editandoFases === i.id ? 'Fechar' : fases.length ? 'Editar fases' : 'Definir fases'}
                        </button>
                      </div>
                    </td>
                    <td className="num">
                      {exec > 0 ? (
                        <>
                          {fmtPct((exec / (i.quantidade || 1)) * 100, 0)}
                          <div className="peq muted">
                            ≈ {fmtNum(exec)} {i.unidade}
                          </div>
                        </>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {editandoFases && (
          <EditorFases
            key={editandoFases}
            item={obra.itens.find((i) => i.id === editandoFases)!}
            aoSalvar={(fases) => {
              setItem(editandoFases, { fases });
              setEditandoFases(null);
            }}
          />
        )}
      </div>

      {/* ---------------- QUADRO DE AVANÇO ---------------- */}
      {itemQ && (
        <div className="card">
          <h2>Quadro de avanço por local e fase</h2>
          <label className="campo" style={{ maxWidth: 520, margin: '.4rem 0 .6rem' }}>
            Etapa
            <select id="quadro-etapa" value={itemQ.id} onChange={(e) => setItemQuadro(e.target.value)}>
              {itensAtivos.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.codigo} {i.descricao}
                </option>
              ))}
            </select>
          </label>
          <QuadroAvanco obra={obra} item={itemQ} data={hoje} aoClicar={prepararLancamento} />
          <div className="muted peq" style={{ marginTop: '.4rem' }}>
            Clique numa célula para lançar a produção daquele local e fase. Etapa inteira: <b>{fmtPct(executadoItem(obra, itemQ.id, hoje))}</b> (considera também o
            % lançado na aba Andamento).
          </div>
        </div>
      )}

      {/* ---------------- SERVIÇOS POR PERCENTUAL ---------------- */}
      <ServicosPorPercentual obra={obra} atualizar={atualizar} />

      {/* ---------------- MAPA DA FACHADA ---------------- */}
      <MapaFachada
        obra={obra}
        hoje={hoje}
        addApontamentos={addApontamentos}
        trocarApontamentos={(fn) => atualizar((o) => ({ ...o, apontamentos: fn(o) }))}
        atualizarLocal={(id, patch) => setLocais((ls) => ls.map((x) => (x.id === id ? { ...x, ...patch } : x)))} />

      {/* ---------------- LANÇAMENTO DO DIÁRIO ---------------- */}
      <div className="card" id="form-producao">
        <div className="linha entre">
          <div>
            <h2>Lançar produção</h2>
            <div className="muted peq">
              Escolha o período e o local, marque as etapas feitas e informe, para cada uma, a quantidade ou o % concluído — ou, em fachada, o trecho
              (colunas e pavimentos), que vale para todas as etapas marcadas.
            </div>
          </div>
          <div className="linha">
            <button
              className="btn sec mini"
              onClick={async () => {
                const e = await baixarRdoDaObra(obra);
                if (e) setMsgF(e);
              }}
              title="Planilha Excel de RDO em branco, já com as etapas e locais desta obra, para a equipe preencher (alternativa ao Mais Controle)"
            >
              Baixar planilha de RDO (Excel)
            </button>
            <Importador
              tipo="diario"
              rotulo="Importar planilha de RDO preenchida"
              aoImportarArquivo={async (arquivo) => {
                const { producao, dias } = await lerRdo(arquivo);
                const p = importarDiario(obra, producao);
                const d = importarDias(dias);
                atualizar((o) => ({
                  ...o,
                  apontamentos: [...(o.apontamentos ?? []), ...p.registros],
                  // um registro por dia: o importado substitui o da mesma data
                  diasRdo: [...(o.diasRdo ?? []).filter((x) => !d.registros.some((n) => n.data === x.data)), ...d.registros],
                }));
                const avisos = [...p.avisos, ...d.avisos];
                if (d.registros.length) avisos.unshift(`${d.registros.length} dia(s) com clima, efetivo e ocorrências importados.`);
                return { qtd: p.registros.length + d.registros.length, avisos };
              }}
            />
          </div>
        </div>

        <div className="form" style={{ marginTop: '.75rem' }}>
          <label className="campo">
            De (opcional)
            <input id="d-de" type="date" value={f.de} max={f.ate} onChange={(e) => setF((x) => ({ ...x, de: e.target.value }))} />
          </label>
          <label className="campo">
            Até
            <input id="d-data" type="date" value={f.ate} onChange={(e) => setF((x) => ({ ...x, ate: e.target.value }))} />
          </label>
          <label className="campo">
            Local
            <select
              id="d-local"
              value={f.localId}
              onChange={(e) => {
                const id = e.target.value;
                setF((x) => ({ ...x, localId: id }));
                // ao trocar de local, mantém só as etapas que existem nele
                setEtapasF((l) => (id ? l.filter((eid) => (obra.itens.find((i) => i.id === eid)?.locais ?? []).includes(id)) : l));
              }}
            >
              <option value="">— etapa inteira —</option>
              {locais.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.nome}
                </option>
              ))}
            </select>
          </label>
          <label className="campo">
            Equipe
            <input id="d-equipe" value={f.equipe} onChange={(e) => setF((x) => ({ ...x, equipe: e.target.value }))} />
          </label>
        </div>

        <div className="aplicar-servicos">
          <div className="linha entre">
            <b className="peq">
              Etapas executadas ({etapasF.length} marcada{etapasF.length === 1 ? '' : 's'})
            </b>
            <div className="linha">
              <button className="btn sec mini" onClick={() => setEtapasF(etapasDoLocal.filter((i) => !ehAdministracao(i)).map((i) => i.id))}>
                Todas de execução
              </button>
              <button className="btn sec mini" onClick={() => setEtapasF([])}>
                Nenhuma
              </button>
            </div>
          </div>
          <div className="lista-servicos">
            {etapasDoLocal.map((i) => (
              <label key={i.id} className="peq">
                <input type="checkbox" style={{ width: 'auto' }} checked={etapasF.includes(i.id)} onChange={(e) => alternarEtapa(i.id, e.target.checked)} />{' '}
                <b>{i.codigo}</b> {i.descricao}
              </label>
            ))}
          </div>
        </div>

        {etapasF.length > 0 && (
          <div className="tabela-wrap" style={{ marginTop: '.6rem' }}>
            <table>
              <thead>
                <tr>
                  <th>Etapa</th>
                  <th>Fase</th>
                  <th className="num">Quantidade feita no período</th>
                  <th className="num">ou % concluído (acumulado)</th>
                </tr>
              </thead>
              <tbody>
                {etapasF.map((id) => {
                  const it = obra.itens.find((x) => x.id === id);
                  if (!it) return null;
                  const c = campoEtapa(id);
                  const fasesIt = fasesDoItem(it).filter((x) => x.nome);
                  return (
                    <tr key={id}>
                      <td>
                        <b>{it.codigo}</b> {it.descricao}
                      </td>
                      <td>
                        <select value={c.fase} onChange={(e) => mudarEtapa(id, { fase: e.target.value })} disabled={!fasesIt.length} aria-label={`Fase de ${it.codigo}`}>
                          <option value="">{fasesIt.length ? '— serviço inteiro —' : 'Serviço único'}</option>
                          {fasesIt.map((x) => (
                            <option key={x.nome} value={x.nome}>
                              {x.nome}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="num">
                        <input
                          inputMode="decimal"
                          style={{ width: 110, textAlign: 'right' }}
                          placeholder={it.unidade}
                          value={c.quantidade}
                          onChange={(e) => mudarEtapa(id, { quantidade: e.target.value })}
                          aria-label={`Quantidade de ${it.codigo}`}
                        />
                      </td>
                      <td className="num">
                        <input
                          inputMode="decimal"
                          style={{ width: 90, textAlign: 'right' }}
                          placeholder="%"
                          value={c.percentual}
                          onChange={(e) => mudarEtapa(id, { percentual: e.target.value })}
                          aria-label={`% concluído de ${it.codigo}`}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {localF && ehFachada(localF) && (
          <div className="form" style={{ marginTop: '.6rem' }}>
            <label className="campo">
              Trecho: coluna(s)
              <input id="d-prumada" placeholder="Ex.: 3 ou 1-4" value={f.prumada} onChange={(e) => setF((x) => ({ ...x, prumada: e.target.value }))} />
            </label>
            <label className="campo">
              Do pavimento
              <input id="d-pavde" inputMode="numeric" placeholder="Ex.: 6" value={f.pavDe} onChange={(e) => setF((x) => ({ ...x, pavDe: e.target.value }))} />
            </label>
            <label className="campo">
              Até o pavimento
              <input id="d-pavate" inputMode="numeric" placeholder="Ex.: 3" value={f.pavAte} onChange={(e) => setF((x) => ({ ...x, pavAte: e.target.value }))} />
            </label>
            <label className="campo" style={{ justifyContent: 'flex-end' }}>
              <span>
                <input type="checkbox" style={{ width: 'auto' }} checked={f.execucao} onChange={(e) => setF((x) => ({ ...x, execucao: e.target.checked }))} /> Em execução
                (ainda não pronto)
              </span>
            </label>
          </div>
        )}

        <label className="campo largo" style={{ marginTop: '.6rem' }}>
          Observação
          <input id="d-obs" value={f.obs} placeholder="Ex.: teste de estanqueidade iniciado (72 h), faltou material…" onChange={(e) => setF((x) => ({ ...x, obs: e.target.value }))} />
        </label>
        <div className="linha" style={{ marginTop: '.75rem' }}>
          <button className="btn" onClick={lancar}>
            Registrar produção
          </button>
          {msgF && <span className="peq">{msgF}</span>}
        </div>
      </div>

      {/* ---------------- DIAS DO RDO ---------------- */}
      <DiasRdo obra={obra} atualizar={atualizar} />

      {/* ---------------- HISTÓRICO ---------------- */}
      <div className="card">
        <h2>Produção registrada ({historico.length})</h2>
        {historico.length === 0 ? (
          <div className="muted">Nenhum registro ainda.</div>
        ) : (
          <div className="tabela-wrap" style={{ maxHeight: 420 }}>
            <table>
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Etapa / fase</th>
                  <th>Local / trecho</th>
                  <th className="num">Registro</th>
                  <th>Equipe / obs.</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {historico.map((a) => {
                  const i = obra.itens.find((x) => x.id === a.itemId);
                  const l = locais.find((x) => x.id === a.localId);
                  return (
                    <tr key={a.id}>
                      <td>
                        {a.dataInicio ? (
                          <>
                            {fmtData(a.dataInicio)}
                            <div className="peq muted">a {fmtData(a.data)}</div>
                          </>
                        ) : (
                          fmtData(a.data)
                        )}
                      </td>
                      <td>
                        {i ? `${i.codigo} ${i.descricao}` : '(etapa excluída)'}
                        {a.fase && <div className="peq muted">Fase: {a.fase}</div>}
                      </td>
                      <td className="peq">
                        {l?.nome ?? 'Etapa inteira'}
                        {a.panos?.length ? (
                          <div className="muted">
                            {a.panos.length} pano(s){a.situacao === 'execucao' ? ' em execução' : ' prontos'}
                          </div>
                        ) : null}
                      </td>
                      <td className="num">
                        {a.percentual != null ? (
                          <>{fmtPct(a.percentual, 0)} concluído</>
                        ) : (
                          <>
                            {fmtNum(quantidadeDoApontamento(obra, a))} {i?.unidade}
                          </>
                        )}
                      </td>
                      <td className="peq muted">{[a.equipe, a.observacao].filter(Boolean).join(' · ')}</td>
                      <td>
                        <button
                          className="btn perigo mini"
                          title="Excluir registro"
                          onClick={() => atualizar((o) => ({ ...o, apontamentos: (o.apontamentos ?? []).filter((x) => x.id !== a.id) }))}
                        >
                          ✕
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */

function EditorFases({ item, aoSalvar }: { item: ItemOrcamento; aoSalvar: (f: Fase[]) => void }) {
  const [fases, setFases] = useState<Fase[]>(item.fases?.length ? item.fases : []);
  const soma = fases.reduce((s, x) => s + (x.peso || 0), 0);
  return (
    <div className="card" style={{ background: 'var(--brand-soft)', marginTop: '.75rem' }}>
      <div className="linha entre">
        <h3 style={{ margin: 0 }}>
          Fases de {item.codigo} {item.descricao}
        </h3>
        <label className="campo" style={{ minWidth: 260 }}>
          Usar um modelo
          <select id="fases-modelo" value="" onChange={(e) => e.target.value && setFases(FASES_PADRAO[e.target.value].map((x) => ({ ...x })))}>
            <option value="">— escolha —</option>
            {Object.keys(FASES_PADRAO).map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
        </label>
      </div>
      <table style={{ marginTop: '.5rem', maxWidth: 560 }}>
        <thead>
          <tr>
            <th>Fase</th>
            <th className="num">Peso no avanço (%)</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {fases.map((x, k) => (
            <tr key={k}>
              <td>
                <input id={`fase-nome-${k}`} value={x.nome} onChange={(e) => setFases((l) => l.map((y, j) => (j === k ? { ...y, nome: e.target.value } : y)))} />
              </td>
              <td className="num">
                <Num id={`fase-peso-${k}`} largura={70} valor={x.peso} aoMudar={(n) => setFases((l) => l.map((y, j) => (j === k ? { ...y, peso: n } : y)))} />
              </td>
              <td>
                <button className="btn perigo mini" title="Remover fase" onClick={() => setFases((l) => l.filter((_, j) => j !== k))}>
                  ✕
                </button>
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td>Total</td>
            <td className={`num ${fases.length && Math.abs(soma - 100) > 0.01 ? 'neg' : ''}`}>{fmtNum(soma)}%</td>
            <td />
          </tr>
        </tfoot>
      </table>
      {fases.length > 0 && Math.abs(soma - 100) > 0.01 && <div className="aviso">Os pesos somam {fmtNum(soma)}%. O aplicativo considera a proporção entre eles, mas o ideal é somar 100%.</div>}
      <div className="linha" style={{ marginTop: '.6rem' }}>
        <button className="btn sec" onClick={() => setFases((l) => [...l, { nome: '', peso: 0 }])}>
          + Fase
        </button>
        <button className="btn" onClick={() => aoSalvar(fases.filter((x) => x.nome.trim()))}>
          Salvar fases
        </button>
        {fases.length > 0 && (
          <button className="btn sec" onClick={() => aoSalvar([])}>
            Remover todas (serviço único)
          </button>
        )}
      </div>
    </div>
  );
}

function QuadroAvanco({
  obra,
  item,
  data,
  aoClicar,
}: {
  obra: Obra;
  item: ItemOrcamento;
  data: string;
  aoClicar: (item: ItemOrcamento, localId: string | undefined, fase: string) => void;
}) {
  const fases = fasesDoItem(item);
  const locaisItem = locaisDoItem(obra, item);
  const linhas: { id: string | undefined; nome: string }[] = locaisItem.length ? locaisItem.map((l) => ({ id: l.id, nome: l.nome })) : [{ id: undefined, nome: 'Etapa inteira' }];
  const pesoTotal = fases.reduce((s, x) => s + x.peso, 0);
  return (
    <div className="tabela-wrap">
      <table className="quadro">
        <thead>
          <tr>
            <th>Local</th>
            {fases.map((x) => (
              <th key={x.nome} className="num">
                {x.nome || 'Serviço'}
                {x.nome && <div className="peq muted">peso {x.peso}%</div>}
              </th>
            ))}
            <th className="num">Local</th>
          </tr>
        </thead>
        <tbody>
          {linhas.map((l) => {
            const avancos = fases.map((x) => avancoLocalFase(obra, item, l.id, x.nome, data));
            const totalLocal = avancos.reduce((s, p, k) => s + (p * fases[k].peso) / (pesoTotal || 1), 0);
            return (
              <tr key={l.id ?? 'todos'}>
                <td>{l.nome}</td>
                {avancos.map((p, k) => (
                  <td key={k} className="num">
                    <button
                      type="button"
                      className="celula-avanco"
                      style={{ background: corAvanco(p), color: p > 55 ? '#fff' : 'var(--ink)' }}
                      onClick={() => aoClicar(item, l.id, fases[k].nome)}
                      title={`${l.nome}${fases[k].nome ? ` · ${fases[k].nome}` : ''}: ${fmtPct(p, 0)} — clique para lançar`}
                    >
                      {fmtPct(p, 0)}
                    </button>
                  </td>
                ))}
                <td className="num">
                  <b>{fmtPct(totalLocal, 0)}</b>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function MapaFachada({
  obra,
  hoje,
  addApontamentos,
  trocarApontamentos,
  atualizarLocal,
}: {
  obra: Obra;
  hoje: string;
  addApontamentos: (a: Apontamento[]) => void;
  trocarApontamentos: (fn: (o: Obra) => Apontamento[]) => void;
  atualizarLocal: (id: string, patch: Partial<Local>) => void;
}) {
  const GERAL = '__geral';
  const itens = obra.itens.filter((i) => vaiNoMapa(obra, i));
  const [itemSel, setItemSel] = useState(GERAL);
  const [localSel, setLocalSel] = useState('');
  const [faseSel, setFaseSel] = useState('');
  const geral = itemSel === GERAL || !itens.some((i) => i.id === itemSel);
  const item = geral ? undefined : itens.find((i) => i.id === itemSel);
  // fachadas disponíveis: as da etapa escolhida, ou todas que têm algum serviço no mapa
  const fachadasMapa = (obra.locais ?? []).filter((l) => ehFachada(l) && itens.some((i) => (i.locais ?? []).includes(l.id)));
  const locaisOpc = item ? locaisDoItem(obra, item).filter(ehFachada) : fachadasMapa;
  const local = locaisOpc.find((l) => l.id === localSel) ?? locaisOpc[0];
  const fases = item ? fasesDoItem(item).filter((x) => x.nome) : [];
  const fase = fases.find((x) => x.nome === faseSel)?.nome ?? fases[0]?.nome ?? '';
  const itensDoLocal = local ? itens.filter((i) => (i.locais ?? []).includes(local.id)) : [];
  const [aplicar, setAplicar] = useState<Set<string> | null>(null); // null = padrão (todos na visão geral, a etapa do mapa na visão por etapa)
  const alvo = aplicar ?? new Set(geral ? itensDoLocal.map((i) => i.id) : item ? [item.id] : []);
  const [selecao, setSelecao] = useState<Set<string>>(new Set());
  const [de, setDe] = useState('');
  const [ate, setAte] = useState(hoje);
  const [equipe, setEquipe] = useState('');
  const [msg, setMsg] = useState('');
  const [formato, setFormato] = useState(false);
  const [tamanhos, setTamanhos] = useState(false);

  // situação dos panos por serviço (na visão por etapa, filtrando a fase escolhida)
  const estadosPorItem = useMemo(() => {
    const m = new Map<string, Map<string, EstadoPano>>();
    if (!local) return m;
    for (const i of itensDoLocal) m.set(i.id, estadoPanos(obra, i.id, local.id, undefined, !geral && item?.id === i.id ? fase : undefined));
    return m;
  }, [obra, local, itensDoLocal.map((i) => i.id).join(), geral, item?.id, fase]);

  if (!local || !itensDoLocal.length) return null;
  const estados = item ? estadosPorItem.get(item.id) ?? new Map<string, EstadoPano>() : new Map<string, EstadoPano>();
  /** Altura da linha no desenho, na proporção da altura do nível (24 px = nível médio). */
  const alturaLinha = (pv: number) => Math.round(Math.min(48, Math.max(16, 24 * fracaoPavimento(local, pv) * niveis(local))));
  const existentes = panosExistentes(local);
  const inexistentes = new Set(local.inexistentes ?? []);
  const existe = (k: string) => {
    const [p, v] = k.split('-').map(Number);
    return panoExiste(local, p, v);
  };
  /** Visão geral: quantos serviços estão prontos / em execução num pano. */
  const resumoPano = (k: string) => {
    let pr = 0;
    let ex = 0;
    for (const i of itensDoLocal) {
      const e = estadosPorItem.get(i.id)?.get(k);
      if (e?.situacao === 'pronto') pr++;
      else if (e?.situacao === 'execucao') ex++;
    }
    return { pr, ex, n: itensDoLocal.length };
  };
  const limpar = () => setSelecao(new Set());
  const trocarVisao = (fn: () => void) => {
    fn();
    limpar();
    setAplicar(null);
  };

  const alternarFormato = (k: string) => {
    const n = new Set(inexistentes);
    if (n.has(k)) n.delete(k);
    else n.add(k);
    atualizarLocal(local.id, { inexistentes: [...n] });
  };
  const alternar = (k: string) => {
    if (formato) return alternarFormato(k);
    if (!existe(k)) return;
    setSelecao((s) => {
      const n = new Set(s);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  };
  const selecionarPrumada = (pr: number) => {
    const chaves = pavimentosDeCima(local).map((pv) => chavePano(pr, pv));
    if (formato) {
      const n = new Set(inexistentes);
      const existentesCol = chaves.filter((k) => !n.has(k));
      if (existentesCol.length <= 1) chaves.forEach((k) => n.delete(k));
      else n.add(existentesCol[0]); // o mais alto que ainda existe
      atualizarLocal(local.id, { inexistentes: [...n] });
      return;
    }
    setSelecao((s) => {
      const n = new Set(s);
      const livres = chaves.filter((k) => existe(k));
      const todas = livres.every((k) => n.has(k));
      livres.forEach((k) => (todas ? n.delete(k) : n.add(k)));
      return n;
    });
  };
  const selecionarPavimento = (pv: number) => {
    if (formato) return;
    setSelecao((s) => {
      const n = new Set(s);
      const livres = Array.from({ length: local.prumadas }, (_, k) => chavePano(k + 1, pv)).filter((k) => existe(k));
      const todas = livres.every((k) => n.has(k));
      livres.forEach((k) => (todas ? n.delete(k) : n.add(k)));
      return n;
    });
  };

  const registrar = (situacao?: 'execucao') => {
    if (!selecao.size || !alvo.size) return;
    if (de && de > ate) return setMsg('O início do período não pode ser depois do fim.');
    const novos: Apontamento[] = [];
    let total = 0;
    for (const i of itensDoLocal.filter((x) => alvo.has(x.id))) {
      const est = estadosPorItem.get(i.id) ?? new Map<string, EstadoPano>();
      const panos = [...selecao].filter((k) => existe(k) && est.get(k)?.situacao !== 'pronto' && !(situacao === 'execucao' && est.get(k)?.situacao === 'execucao'));
      if (!panos.length) continue;
      const qtd = qtdDosPanos(obra, i, local, panos) * (situacao === 'execucao' ? PESO_EXECUCAO : 1);
      total++;
      novos.push({
        id: uid(),
        data: ate,
        dataInicio: de && de < ate ? de : undefined,
        itemId: i.id,
        localId: local.id,
        fase: !geral && item?.id === i.id && fase ? fase : undefined,
        quantidade: qtd,
        panos,
        situacao,
        equipe: equipe || undefined,
      });
    }
    if (!novos.length) return setMsg('Nada a registrar: esses panos já estão nessa situação nos serviços escolhidos.');
    addApontamentos(novos);
    setMsg(
      `${selecao.size} pano(s) marcados como ${situacao === 'execucao' ? 'em execução' : 'prontos'} em ${total} serviço(s)${de && de < ate ? `, de ${fmtData(de)} a ${fmtData(ate)}` : `, em ${fmtData(ate)}`}.`,
    );
    limpar();
  };

  /** Desmarca os panos selecionados nos serviços escolhidos: o pano volta a ficar em branco (a executar). */
  const desmarcar = () => {
    if (!selecao.size || !alvo.size) return;
    const soFase = !geral && item && fase ? { itemId: item.id, fase } : null;
    const afeta = (a: Apontamento) =>
      a.localId === local.id && alvo.has(a.itemId) && !!a.panos?.some((k) => selecao.has(k)) && (!soFase || a.itemId !== soFase.itemId || (a.fase ?? '') === soFase.fase);
    const n = (obra.apontamentos ?? []).filter(afeta).length;
    if (!n) return setMsg('Esses panos já estão em branco nos serviços escolhidos.');
    trocarApontamentos((o) =>
      (o.apontamentos ?? []).flatMap((a) => {
        if (!afeta(a)) return [a];
        const resto = a.panos!.filter((k) => !selecao.has(k));
        if (!resto.length) return [];
        const novo = { ...a, panos: resto };
        return [{ ...novo, quantidade: quantidadeDoApontamento(o, novo) }];
      }),
    );
    setMsg(`${selecao.size} pano(s) desmarcados (voltaram a ficar em branco) em ${n} registro(s) do diário.`);
    limpar();
  };

  // resumo do cabeçalho
  let resumo: string;
  if (geral) {
    let completos = 0;
    for (let p = 1; p <= local.prumadas; p++)
      for (let v = 1; v <= niveis(local); v++) {
        const k = chavePano(p, v);
        if (existe(k) && resumoPano(k).pr === itensDoLocal.length) completos++;
      }
    resumo = `${completos} de ${existentes} panos com todos os ${itensDoLocal.length} serviços prontos`;
  } else {
    const prontos = [...estados].filter(([k, e]) => e.situacao === 'pronto' && existe(k)).length;
    const emExec = [...estados].filter(([k, e]) => e.situacao === 'execucao' && existe(k)).length;
    resumo = `${prontos} prontos e ${emExec} em execução de ${existentes} panos (${fmtPct(((prontos + emExec * PESO_EXECUCAO) / Math.max(1, existentes)) * 100, 0)})`;
  }

  return (
    <div className="card">
      <div className="linha entre">
        <h2>Mapa da fachada</h2>
        <div className="linha">
          <button className={`btn mini ${tamanhos ? '' : 'sec'}`} onClick={() => setTamanhos((t) => !t)}>
            {tamanhos ? 'Fechar tamanhos' : 'Tamanhos dos panos'}
          </button>
          <button className={`btn mini ${formato ? '' : 'sec'}`} onClick={() => (setFormato((f) => !f), limpar())}>
            {formato ? 'Concluir formato' : 'Editar formato da fachada'}
          </button>
        </div>
      </div>
      <div className="linha" style={{ margin: '.5rem 0' }}>
        <label className="campo" style={{ minWidth: 240, flex: 1 }}>
          Mostrar
          <select id="mapa-etapa" value={geral ? GERAL : item!.id} onChange={(e) => trocarVisao(() => (setItemSel(e.target.value), setFaseSel('')))}>
            <option value={GERAL}>Visão geral: todos os serviços da fachada</option>
            {itens.map((i) => (
              <option key={i.id} value={i.id}>
                {i.codigo} {i.descricao}
              </option>
            ))}
          </select>
        </label>
        {fases.length > 0 && (
          <label className="campo" style={{ minWidth: 180 }}>
            Fase
            <select id="mapa-fase" value={fase} onChange={(e) => trocarVisao(() => setFaseSel(e.target.value))}>
              {fases.map((x) => (
                <option key={x.nome} value={x.nome}>
                  {x.nome}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="campo" style={{ minWidth: 180 }}>
          Fachada
          <select id="mapa-local" value={local.id} onChange={(e) => trocarVisao(() => setLocalSel(e.target.value))}>
            {locaisOpc.map((l) => (
              <option key={l.id} value={l.id}>
                {l.nome}
              </option>
            ))}
          </select>
        </label>
      </div>

      {tamanhos && (
        <EditorPanos
          key={local.id}
          local={local}
          aoSalvar={(patch) => {
            atualizarLocal(local.id, patch);
            setTamanhos(false);
          }}
          aoCancelar={() => setTamanhos(false)}
        />
      )}

      {formato ? (
        <div className="aviso">
          <b>Editando o formato de “{local.nome}”</b> (vale para todos os serviços). Clique nos panos que <b>não existem</b> (coluna com menos pavimentos, sem
          platibanda) para apagá-los; clique de novo para devolver. O “P” do topo apaga o pano mais alto da coluna. Os panos apagados saem do cálculo.
        </div>
      ) : (
        <div className="peq" style={{ marginBottom: '.5rem' }}>
          <b>{local.nome}</b>
          {!geral && fase && ` · ${fase}`}: {resumo}.{' '}
          {!geral && item && <b>Etapa inteira: {fmtPct(executadoItem(obra, item.id, hoje))}</b>}
        </div>
      )}
      <div className="legenda" style={{ marginBottom: '.5rem' }}>
        {geral ? (
          <>
            <span><i style={{ background: 'var(--brand)' }} />Todos os serviços prontos</span>
            <span><i style={{ background: 'color-mix(in srgb, var(--brand) 40%, #fff)' }} />Alguns serviços prontos (mais escuro = mais serviços)</span>
          </>
        ) : (
          <>
            <span><i style={{ background: 'var(--brand)' }} />Pronto</span>
            <span><i style={{ background: '#f2b632' }} />Em execução (conta 50%)</span>
          </>
        )}
        <span><i style={{ background: '#e8ecf0' }} />A executar</span>
        <span><i style={{ background: '#f47230' }} />Selecionado</span>
        {formato && <span><i style={{ background: 'transparent', border: '1px dashed var(--muted)' }} />Não existe</span>}
      </div>
      <div className="tabela-wrap">
        <div
          className={`mapa ${formato ? 'modo-formato' : ''}`}
          style={{
            gridTemplateColumns: `44px ${Array.from({ length: local.prumadas }, (_, k) => `minmax(30px, ${(fracaoPrumada(local, k + 1) * local.prumadas).toFixed(3)}fr)`).join(' ')}`,
          }}
          role="grid"
          aria-label={`Mapa de ${local.nome}`}
        >
          <div className="mapa-canto peq muted">Pav.</div>
          {Array.from({ length: local.prumadas }, (_, k) => (
            <button
              key={k}
              type="button"
              className="mapa-cab"
              onClick={() => selecionarPrumada(k + 1)}
              title={
                formato
                  ? 'Apagar o pano mais alto desta coluna (com 1 pano, restaura a coluna inteira)'
                  : `Selecionar a coluna ${k + 1} inteira${local.larguras?.[k] ? ` (largura ${fmtNum(local.larguras[k])} m)` : ''}`
              }
            >
              P{k + 1}
              {local.larguras?.[k] ? <span className="mapa-larg">{fmtNum(local.larguras[k])}</span> : null}
            </button>
          ))}
          {pavimentosDeCima(local).map((pv) => (
            <div key={pv} style={{ display: 'contents' }}>
              <button
                type="button"
                className="mapa-pav mapa-pav-btn peq muted"
                style={{ height: alturaLinha(pv) }}
                onClick={() => selecionarPavimento(pv)}
                title={`Selecionar o pavimento inteiro${ehPlatibanda(local, pv) ? ` (platibanda, ${fmtNum(local.platibanda!)} m)` : local.alturas?.[pv - 1] ? ` (${fmtNum(local.alturas[pv - 1])} m)` : ''}`}
              >
                {ehPlatibanda(local, pv) ? 'Platib.' : `${pv}º`}
              </button>
              {Array.from({ length: local.prumadas }, (_, k) => {
                const ch = chavePano(k + 1, pv);
                const naoExiste = inexistentes.has(ch);
                const sel = selecao.has(ch);
                const onde = `Coluna ${k + 1}, ${ehPlatibanda(local, pv) ? 'platibanda' : `${pv}º pav.`}`;
                let classe = '';
                let estilo: CSSProperties = { height: alturaLinha(pv) };
                let titulo = onde;
                if (naoExiste) {
                  classe = 'inexistente';
                  titulo = `${onde} — não existe${formato ? ' (clique para devolver)' : ''}`;
                } else if (sel) classe = 'sel';
                else if (geral) {
                  const r = resumoPano(ch);
                  titulo = `${onde} — ${r.pr} de ${r.n} serviços prontos${r.ex ? `, ${r.ex} em execução` : ''}`;
                  if (r.pr === r.n) classe = 'feito';
                  else if (r.pr || r.ex) estilo = { ...estilo, background: `color-mix(in srgb, var(--brand) ${Math.round(15 + ((r.pr + r.ex * PESO_EXECUCAO) / r.n) * 70)}%, #ffffff)` };
                } else {
                  const est = estados.get(ch);
                  if (est) {
                    classe = est.situacao === 'pronto' ? 'feito' : 'execucao';
                    titulo = `${onde} — ${est.situacao === 'pronto' ? 'pronto' : 'em execução'} desde ${fmtData(est.data)}`;
                  }
                }
                return (
                  <button
                    key={ch}
                    type="button"
                    className={`pano ${classe}`}
                    style={estilo}
                    title={titulo}
                    aria-pressed={sel}
                    disabled={naoExiste && !formato}
                    onClick={() => alternar(ch)}
                  />
                );
              })}
            </div>
          ))}
        </div>
      </div>

      {!formato && (
        <>
          <div className="aplicar-servicos">
            <div className="linha entre">
              <b className="peq">Aplicar aos serviços ({alvo.size} de {itensDoLocal.length})</b>
              <div className="linha">
                <button className="btn sec mini" onClick={() => setAplicar(new Set(itensDoLocal.map((i) => i.id)))}>
                  Todos
                </button>
                <button className="btn sec mini" onClick={() => setAplicar(new Set())}>
                  Nenhum
                </button>
              </div>
            </div>
            <div className="lista-servicos">
              {itensDoLocal.map((i) => (
                <label key={i.id} className="peq">
                  <input
                    type="checkbox"
                    style={{ width: 'auto' }}
                    checked={alvo.has(i.id)}
                    onChange={(e) => {
                      const n = new Set(alvo);
                      if (e.target.checked) n.add(i.id);
                      else n.delete(i.id);
                      setAplicar(n);
                    }}
                  />{' '}
                  <b>{i.codigo}</b> {i.descricao}
                </label>
              ))}
            </div>
          </div>
          <div className="linha" style={{ marginTop: '.75rem', alignItems: 'flex-end' }}>
            <label className="campo" style={{ maxWidth: 160 }}>
              De (opcional)
              <input id="mapa-de" type="date" value={de} max={ate} onChange={(e) => setDe(e.target.value)} />
            </label>
            <label className="campo" style={{ maxWidth: 160 }}>
              Até
              <input id="mapa-data" type="date" value={ate} onChange={(e) => setAte(e.target.value)} />
            </label>
            <label className="campo" style={{ maxWidth: 200 }}>
              Equipe (opcional)
              <input id="mapa-equipe" value={equipe} onChange={(e) => setEquipe(e.target.value)} />
            </label>
            <button className="btn" disabled={!selecao.size || !alvo.size} onClick={() => registrar()}>
              Marcar {selecao.size || ''} pano(s) como prontos
            </button>
            <button className="btn sec" disabled={!selecao.size || !alvo.size} onClick={() => registrar('execucao')}>
              Marcar em execução
            </button>
            <BotaoConfirmar
              className="btn perigo"
              disabled={!selecao.size || !alvo.size}
              confirmar={`Deixar ${selecao.size} pano(s) em branco?`}
              aoConfirmar={desmarcar}
              title="Apaga a marcação (pronto ou em execução) dos panos selecionados, nos serviços marcados em “Aplicar aos serviços”"
            >
              Desmarcar (deixar em branco)
            </BotaoConfirmar>
            {selecao.size > 0 && (
              <button className="btn sec" onClick={limpar}>
                Limpar seleção
              </button>
            )}
          </div>
          {msg && <div className="sucesso">{msg}</div>}
          <div className="muted peq" style={{ marginTop: '.4rem' }}>
            Selecione panos (ou clique no “P” do topo para a coluna, ou no número do pavimento para a linha inteira), marque os serviços em “Aplicar aos
            serviços” e clique em <b>prontos</b> ou <b>em execução</b>. Com “De” preenchido, o registro vale para o período (o avanço conta na data final).
            Marcou errado? Selecione os mesmos panos e clique em <b>Desmarcar (deixar em branco)</b>.
          </div>
        </>
      )}
    </div>
  );
}

function DiasRdo({ obra, atualizar }: Props) {
  const dias = [...(obra.diasRdo ?? [])].sort((a, b) => (a.data < b.data ? 1 : -1));
  if (!dias.length) {
    return (
      <div className="card">
        <h2>Condições dos dias (RDO)</h2>
        <div className="muted">
          Nenhum dia importado. A aba "Dias" do RDO traz clima, efetivo, horas paradas e ocorrências — base para justificar prorrogação de prazo.
        </div>
      </div>
    );
  }
  const impraticaveis = dias.filter((d) => d.condicao === 'impraticavel').length;
  const parciais = dias.filter((d) => d.condicao === 'parcial').length;
  const horas = dias.reduce((s, d) => s + d.horasParadas, 0);
  const efetivoMedio = dias.reduce((s, d) => s + d.efetivoProprio + d.efetivoTerceirizado, 0) / dias.length;
  return (
    <div className="card">
      <h2>Condições dos dias (RDO)</h2>
      <div className="linha peq" style={{ margin: '.4rem 0 .6rem', gap: '1.25rem' }}>
        <span>
          <b>{dias.length}</b> dia(s) registrados
        </span>
        <span className={impraticaveis ? 'neg' : ''}>
          <b>{impraticaveis}</b> impraticável(is)
        </span>
        <span>
          <b>{parciais}</b> parcialmente praticável(is)
        </span>
        <span>
          <b>{fmtNum(horas)}</b> horas paradas
        </span>
        <span>
          Efetivo médio <b>{fmtNum(efetivoMedio)}</b> pessoas/dia
        </span>
      </div>
      <div className="tabela-wrap" style={{ maxHeight: 380 }}>
        <table>
          <thead>
            <tr>
              <th>Data</th>
              <th>Clima (manhã / tarde)</th>
              <th>Condição</th>
              <th className="num">Efetivo próprio</th>
              <th className="num">Terceirizado</th>
              <th className="num">Horas paradas</th>
              <th>Motivo / ocorrências</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {dias.map((d) => (
              <tr key={d.id}>
                <td>
                  {fmtData(d.data)}
                  {d.responsavel && <div className="peq muted">{d.responsavel}</div>}
                </td>
                <td className="peq">
                  {d.climaManha || '—'} / {d.climaTarde || '—'}
                </td>
                <td>
                  <span className={`tag ${d.condicao === 'impraticavel' ? 'critico' : d.condicao === 'parcial' ? 'atencao' : 'ok'}`}>{ROTULO_CONDICAO[d.condicao]}</span>
                </td>
                <td className="num">{d.efetivoProprio || '—'}</td>
                <td className="num">{d.efetivoTerceirizado || '—'}</td>
                <td className="num">{d.horasParadas || '—'}</td>
                <td className="peq">
                  {d.motivoParalisacao && <b>{d.motivoParalisacao}. </b>}
                  {d.link && /^https:\/\//i.test(d.link) && (
                    <a href={d.link} target="_blank" rel="noopener noreferrer" style={{ marginRight: 6 }}>
                      Abrir RDO original
                    </a>
                  )}
                  {d.ocorrencias}
                </td>
                <td>
                  <button
                    className="btn perigo mini"
                    title="Excluir dia"
                    onClick={() => atualizar((o) => ({ ...o, diasRdo: (o.diasRdo ?? []).filter((x) => x.id !== d.id) }))}
                  >
                    ✕
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */

/** Tamanhos de balancim usados pela empresa (m). */
const BALANCINS = [2, 3, 4, 5, 6];
/** Medida nominal do balancim mais próxima, sem passar dela (6,20 → 6; 3,20 → 3). */
const nominal = (m: number) => BALANCINS.reduce((melhor, b) => (Math.abs(b - m) < Math.abs(melhor - m) ? b : melhor), BALANCINS[0]);

/** Editor do tamanho dos panos de uma fachada: largura de cada prumada e altura de cada pavimento. */
function EditorPanos({ local, aoSalvar, aoCancelar }: { local: Local; aoSalvar: (p: Partial<Local>) => void; aoCancelar: () => void }) {
  const nP = Math.max(1, local.prumadas);
  const nV = Math.max(1, local.pavimentos);
  const txt = (v?: number) => (v ? String(v).replace('.', ',') : '');
  const [larg, setLarg] = useState<string[]>(() => Array.from({ length: nP }, (_, k) => txt(local.larguras?.[k])));
  const [alt, setAlt] = useState<string[]>(() => Array.from({ length: nV }, (_, k) => txt(local.alturas?.[k])));
  const [todasL, setTodasL] = useState('');
  const [todasA, setTodasA] = useState('');
  const [plat, setPlat] = useState(txt(local.platibanda));
  // formato de cada coluna: quantos pavimentos tem e se tem platibanda
  const inex0 = new Set(local.inexistentes ?? []);
  const [andares, setAndares] = useState<number[]>(() =>
    Array.from({ length: nP }, (_, k) => {
      for (let v = nV; v >= 1; v--) if (!inex0.has(chavePano(k + 1, v))) return v;
      return nV;
    }),
  );
  const [temPlat, setTemPlat] = useState<boolean[]>(() =>
    Array.from({ length: nP }, (_, k) => (local.platibanda ?? 0) > 0 && !inex0.has(chavePano(k + 1, nV + 1))),
  );
  const [todasAnd, setTodasAnd] = useState('');
  const nums = (l: string[]) => l.map((x) => paraNumero(x));
  const L = nums(larg);
  const A = nums(alt);
  const completoL = L.every((x) => x > 0);
  const completoA = A.every((x) => x > 0);
  const parcialL = L.some((x) => x > 0) && !completoL;
  const parcialA = A.some((x) => x > 0) && !completoA;
  const somaL = L.reduce((s, x) => s + x, 0);
  const platN = paraNumero(plat);
  const algumaPlat = temPlat.some(Boolean);
  /** Há platibanda de fato: alguma coluna marcada e altura informada. */
  const comPlat = algumaPlat && platN > 0;
  const somaA = A.reduce((s, x) => s + x, 0) + (comPlat ? platN : 0);
  /** Panos inexistentes pelo formato das colunas (mantém vãos marcados no mapa abaixo do topo de cada coluna). */
  const novosInexistentes = () => {
    const out: string[] = [];
    for (let p = 1; p <= nP; p++) {
      for (let v = 1; v <= nV; v++) {
        const k = chavePano(p, v);
        if (v > andares[p - 1] || inex0.has(k)) out.push(k);
      }
      if (comPlat && !temPlat[p - 1]) out.push(chavePano(p, nV + 1));
    }
    return out;
  };
  // área pelas medidas, só dos panos que existem
  const area =
    completoL && completoA
      ? L.reduce((s, l, k) => {
          let h = 0;
          for (let v = 1; v <= andares[k]; v++) if (!inex0.has(chavePano(k + 1, v))) h += A[v - 1];
          if (comPlat && temPlat[k]) h += platN;
          return s + l * h;
        }, 0)
      : null;
  const colunasBaixas = andares.filter((a) => a < nV).length;
  const semPlat = comPlat ? temPlat.filter((t) => !t).length : 0;

  const salvar = (usarArea: boolean) =>
    aoSalvar({
      larguras: completoL ? L : undefined,
      alturas: completoA ? A : undefined,
      platibanda: comPlat ? platN : undefined,
      inexistentes: novosInexistentes(),
      ...(usarArea && area ? { area: Math.round(area * 100) / 100 } : {}),
    });

  return (
    <div className="card editor-panos">
      <div className="linha entre">
        <h3 style={{ margin: 0 }}>Tamanhos dos panos — {local.nome}</h3>
        <span className="muted peq">
          {nP} colunas × {nV + (comPlat ? 1 : 0)} níveis · <b>{nP * (nV + (comPlat ? 1 : 0)) - novosInexistentes().length}</b> panos existem
        </span>
      </div>
      <p className="muted peq">
        Informe as medidas em metros. Deixe uma lista toda em branco para os panos ficarem iguais naquela direção. Os panos já registrados no diário passam a
        valer o tamanho novo.
      </p>

      <h4>Altura de cada pavimento (m)</h4>
      <div className="linha" style={{ alignItems: 'flex-end' }}>
        <label className="campo" style={{ maxWidth: 160 }}>
          Mesma altura para todos
          <input id="pan-todasA" inputMode="decimal" value={todasA} onChange={(e) => setTodasA(e.target.value)} placeholder="Ex.: 2,90" />
        </label>
        <button className="btn sec mini" onClick={() => todasA && setAlt(alt.map(() => todasA))}>
          Aplicar
        </button>
        <button className="btn sec mini" onClick={() => setAlt(alt.map(() => ''))}>
          Limpar
        </button>
      </div>
      <div className="grade-medidas">
        {alt.map((v, k) => (
          <label key={k} className="campo">
            {k + 1}º pav.
            <input id={`pan-a-${k}`} inputMode="decimal" value={v} onChange={(e) => setAlt(alt.map((x, j) => (j === k ? e.target.value : x)))} />
          </label>
        ))}
      </div>
      {parcialA && <div className="aviso">Faltam alturas: preencha todos os pavimentos (ou limpe todos) para valerem.</div>}

      <h4>Platibanda</h4>
      <div className="linha" style={{ alignItems: 'flex-end' }}>
        <label className="campo" style={{ maxWidth: 160 }}>
          Altura da platibanda (m) — vale para as colunas “com platib.”
          <input id="pan-plat" inputMode="decimal" value={plat} onChange={(e) => setPlat(e.target.value)} placeholder="0 = sem platibanda" />
        </label>
        <span className="muted peq" style={{ maxWidth: 520 }}>
          Vira uma linha a mais no topo do mapa (“Platib.”). No RDO: “Bloco A, P12, platibanda ao 4” ou “do 6 à platibanda”.
          {platN > 0 && !completoA && ' Informe também a altura dos pavimentos para a platibanda entrar na proporção certa.'}
        </span>
      </div>

      <h4>Cada coluna: largura (m), pavimentos e platibanda</h4>
      <p className="muted peq" style={{ margin: '0 0 .3rem' }}>
        Digite a largura real de cada coluna (qualquer medida, ex.: 3,75) e escolha quantos pavimentos ela tem e se tem platibanda. Faça isso uma vez, ao
        montar a fachada; depois, no dia a dia, é só marcar os panos prontos no mapa.
      </p>
      <div className="linha" style={{ alignItems: 'flex-end' }}>
        <span className="peq muted">Todas com:</span>
        {BALANCINS.map((m) => (
          <button key={m} className="btn sec mini" onClick={() => setLarg(larg.map(() => String(m)))}>
            {m} m
          </button>
        ))}
        <label className="campo" style={{ maxWidth: 120 }}>
          Outra medida
          <input id="pan-todasL" inputMode="decimal" value={todasL} onChange={(e) => setTodasL(e.target.value)} placeholder="Ex.: 3,5" />
        </label>
        <button className="btn sec mini" onClick={() => todasL && setLarg(larg.map(() => todasL))}>
          Aplicar
        </button>
        <button
          className="btn sec mini"
          title="Troca medidas como 6,20 ou 3,20 por 6 ou 3 m"
          onClick={() => setLarg(larg.map((x) => (paraNumero(x) > 0 ? String(nominal(paraNumero(x))) : x)))}
        >
          Arredondar para 2, 3, 4, 5 ou 6 m
        </button>
        <button className="btn sec mini" onClick={() => setLarg(larg.map(() => ''))}>
          Limpar
        </button>
      </div>
      <datalist id="medidas-balancim">
        {BALANCINS.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
      <div className="linha" style={{ alignItems: 'flex-end', marginTop: '.4rem' }}>
        <span className="peq muted">Formato — todas as colunas com:</span>
        <select id="pan-todasAnd" value={todasAnd} onChange={(e) => setTodasAnd(e.target.value)} style={{ width: 'auto' }} aria-label="Pavimentos para todas as colunas">
          <option value="">— pavimentos —</option>
          {Array.from({ length: nV }, (_, k) => nV - k).map((n) => (
            <option key={n} value={n}>
              {n} pavimento{n > 1 ? 's' : ''}
            </option>
          ))}
        </select>
        <button className="btn sec mini" onClick={() => todasAnd && setAndares(andares.map(() => Number(todasAnd)))}>
          Aplicar
        </button>
        <button className="btn sec mini" onClick={() => (setTemPlat(temPlat.map(() => true)), !plat && setPlat('2'))}>
          Todas com platibanda
        </button>
        <button className="btn sec mini" onClick={() => setTemPlat(temPlat.map(() => false))}>
          Todas sem platibanda
        </button>
      </div>
      <div className="grade-medidas grade-colunas">
        {larg.map((v, k) => (
          <div key={k} className={`coluna-panos ${andares[k] < nV || (algumaPlat && !temPlat[k]) ? 'diferente' : ''}`}>
            <label className="campo">
              P{k + 1} (m)
              <input
                id={`pan-l-${k}`}
                list="medidas-balancim"
                inputMode="decimal"
                value={v}
                onChange={(e) => setLarg(larg.map((x, j) => (j === k ? e.target.value : x)))}
              />
            </label>
            <select
              value={andares[k]}
              onChange={(e) => setAndares(andares.map((x, j) => (j === k ? Number(e.target.value) : x)))}
              aria-label={`Pavimentos da coluna ${k + 1}`}
              title="Quantos pavimentos esta coluna tem"
            >
              {Array.from({ length: nV }, (_, i) => nV - i).map((n) => (
                <option key={n} value={n}>
                  {n} pav.
                </option>
              ))}
            </select>
            <select
              value={temPlat[k] ? 'com' : 'sem'}
              onChange={(e) => {
                setTemPlat(temPlat.map((x, j) => (j === k ? e.target.value === 'com' : x)));
                if (e.target.value === 'com' && !plat) setPlat('2');
              }}
              aria-label={`Platibanda da coluna ${k + 1}`}
              title="Esta coluna tem platibanda?"
            >
              <option value="sem">sem platib.</option>
              <option value="com">com platib.</option>
            </select>
          </div>
        ))}
      </div>
      {algumaPlat && !(platN > 0) && <div className="aviso">Informe a altura da platibanda (m) logo acima.</div>}
      {(colunasBaixas > 0 || semPlat > 0) && (
        <div className="muted peq" style={{ marginTop: '.3rem' }}>
          {colunasBaixas > 0 && `${colunasBaixas} coluna(s) com menos de ${nV} pavimentos. `}
          {semPlat > 0 && `${semPlat} coluna(s) sem platibanda. `}
          Os panos acima delas não existem e saem do cálculo.
        </div>
      )}
      {parcialL && <div className="aviso">Faltam larguras: preencha todas as prumadas (ou limpe todas) para valerem.</div>}

      <div className="resumo-panos peq">
        Largura total: <b>{completoL ? `${fmtNum(somaL)} m` : '—'}</b> · Altura total{platN > 0 ? ' (com platibanda)' : ''}: <b>{completoA ? `${fmtNum(somaA)} m` : '—'}</b> · Área pelas medidas:{' '}
        <b>{area ? `${fmtNum(area)} m²` : '— (preencha larguras e alturas)'}</b> · Área cadastrada: <b>{fmtNum(local.area)}</b>
      </div>

      <div className="linha" style={{ marginTop: '.6rem' }}>
        <button className="btn" disabled={parcialL || parcialA} onClick={() => salvar(false)}>
          Salvar tamanhos
        </button>
        {area && (
          <button className="btn sec" disabled={parcialL || parcialA} onClick={() => salvar(true)} title="Salva os tamanhos e troca a área do local pela área calculada">
            Salvar e usar {fmtNum(area)} m² como área
          </button>
        )}
        <button className="btn sec" onClick={() => aoSalvar({ larguras: undefined, alturas: undefined, platibanda: platN > 0 ? platN : undefined })}>
          Voltar a panos iguais
        </button>
        <button className="btn sec" onClick={aoCancelar}>
          Cancelar
        </button>
      </div>
    </div>
  );
}
